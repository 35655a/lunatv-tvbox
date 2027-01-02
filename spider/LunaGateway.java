// Integration entrypoint for the MIT-licensed honey52160/mytvbox host.
// The only executable plugin inputs are operator-approved, SHA-256-named files.
package com.github.catvod.host;

import com.github.catvod.DesktopContext;
import com.google.gson.*;
import com.sun.net.httpserver.*;
import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.charset.*;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;

public final class LunaGateway {
    static final Gson JSON = new Gson();
    static final int PORT = 9978;
    static final Path STATE = Path.of(System.getProperty("lunatv.state", "/state"));
    static final Path APPROVED = Path.of(System.getProperty("lunatv.approved", "/approved"));
    static final int MAX_SITES = 500;
    static final int MAX_BODY = 4 * 1024 * 1024;
    static final int MAX_JAR = 64 * 1024 * 1024;
    static final String TOKEN = System.getenv("TVBOX_SPIDER_TOKEN");
    static SiteRegistry registry;
    static final Map<String, JsonObject> saved = new LinkedHashMap<>();

    public static void main(String[] args) throws Exception {
        if (TOKEN == null || TOKEN.length() < 32) throw new IllegalStateException("需要独立的网关令牌");
        Files.createDirectories(STATE);
        DesktopContext context = DesktopContext.init(STATE.resolve("data").toFile());
        registry = new SiteRegistry(new File(System.getProperty("tvbox.home", "/app")), PORT, context);
        Path registryFile = STATE.resolve("sites.json");
        if (Files.exists(registryFile)) {
            for (JsonElement element : JsonParser.parseString(Files.readString(registryFile)).getAsJsonArray()) {
                if (element.isJsonObject()) {
                    JsonObject site = element.getAsJsonObject();
                    try { register(site, false); } catch (Exception ignored) {}
                }
            }
        }
        HttpServer server = HttpServer.create(new InetSocketAddress(System.getProperty("lunatv.bind", "0.0.0.0"), PORT), 32);
        server.createContext("/", LunaGateway::handle);
        server.setExecutor(Executors.newFixedThreadPool(8));
        server.start();
    }
    static String str(JsonObject o, String k) {
        JsonElement v=o.get(k);
        return v != null && v.isJsonPrimitive() && v.getAsJsonPrimitive().isString() ? v.getAsString() : "";
    }
    static boolean authorized(HttpExchange e) {
        String got=e.getRequestHeaders().getFirst("Authorization");
        return got != null && MessageDigest.isEqual(("Bearer " + TOKEN).getBytes(StandardCharsets.UTF_8),got.getBytes(StandardCharsets.UTF_8));
    }
    static void send(HttpExchange e, int code, Object result) throws IOException {
        byte[] data=JSON.toJson(result).getBytes(StandardCharsets.UTF_8);
        e.getResponseHeaders().set("Content-Type","application/json; charset=utf-8");
        e.getResponseHeaders().set("Cache-Control","no-store");
        e.sendResponseHeaders(code,data.length);
        try (OutputStream out=e.getResponseBody()) {out.write(data);}
    }
    static Map<String,Object> result(String key,String name,boolean ready,String error) {
        return Map.of("key",key,"name",name,"ready",ready,"error",error);
    }
    static final class ApprovalException extends IOException {
        ApprovalException(String message) { super(message); }
    }
    static ApprovalException approvalIoError(String label, IOException ex) {
        if (ex instanceof AccessDeniedException)
            return new ApprovalException(label+"无读取权限（检查网关运行 UID/GID 与 /approved 只读挂载）");
        if (ex instanceof NoSuchFileException)
            return new ApprovalException(label+"缺失或不是普通文件");
        return new ApprovalException(label+"读取失败（检查挂载、文件系统和权限）");
    }
    static void checkApprovalFile(Path path, String label, long limit) throws ApprovalException {
        BasicFileAttributes attrs;
        try { attrs=Files.readAttributes(path,BasicFileAttributes.class,LinkOption.NOFOLLOW_LINKS); }
        catch(IOException ex) { throw approvalIoError(label,ex); }
        catch(SecurityException ex) { throw new ApprovalException(label+"无读取权限"); }
        if (!attrs.isRegularFile()) throw new ApprovalException(label+"缺失或不是普通文件");
        if (attrs.size()>limit) throw new ApprovalException(label+"超出大小限制");
    }
    static byte[] readApprovalManifest(Path manifest) throws ApprovalException {
        String label="JAR 审批清单";
        checkApprovalFile(manifest,label,MAX_BODY);
        try(InputStream in=Files.newInputStream(manifest,StandardOpenOption.READ,LinkOption.NOFOLLOW_LINKS)) {
            byte[] data=in.readNBytes(MAX_BODY+1);
            if(data.length>MAX_BODY) throw new ApprovalException(label+"超出大小限制");
            return data;
        } catch(ApprovalException ex) { throw ex; }
        catch(IOException ex) { throw approvalIoError(label,ex); }
        catch(SecurityException ex) { throw new ApprovalException(label+"无读取权限"); }
    }
    static String decodeApprovalManifest(byte[] bytes) throws ApprovalException {
        // Accept UTF-8 and explicitly BOM-marked UTF-16 generated by NAS/Windows tools.
        // Never guess other encodings or replace invalid bytes silently.
        Charset encoding=StandardCharsets.UTF_8;
        int offset=0;
        if(bytes.length>=4 && ((bytes[0]==0 && bytes[1]==0 && (bytes[2]&255)==254 && (bytes[3]&255)==255) ||
                ((bytes[0]&255)==255 && (bytes[1]&255)==254 && bytes[2]==0 && bytes[3]==0)))
            throw new ApprovalException("JAR 审批清单编码不支持（请保存为 UTF-8）");
        if(bytes.length>=3 && (bytes[0]&255)==239 && (bytes[1]&255)==187 && (bytes[2]&255)==191) offset=3;
        else if(bytes.length>=2 && (bytes[0]&255)==255 && (bytes[1]&255)==254) {encoding=StandardCharsets.UTF_16LE;offset=2;}
        else if(bytes.length>=2 && (bytes[0]&255)==254 && (bytes[1]&255)==255) {encoding=StandardCharsets.UTF_16BE;offset=2;}
        try {
            return encoding.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes,offset,bytes.length-offset)).toString();
        } catch(CharacterCodingException ex) {
            throw new ApprovalException("JAR 审批清单编码无效（请保存为 UTF-8）");
        }
    }
    static boolean containsApprovedHash(JsonObject known, String hash) {
        for(Map.Entry<String,JsonElement> entry:known.entrySet())
            if(new JsonPrimitive(hash).equals(entry.getValue())) return true;
        return false;
    }
    static Path approvedJar(String url, String originalSha256) throws Exception {
        // The manifest is supplied by the NAS owner separately, not by subscriptions.
        URI uri;
        try { uri=URI.create(url); }
        catch(IllegalArgumentException ex) { throw new ApprovalException("JAR 地址格式无效"); }
        if (!Set.of("http","https").contains(uri.getScheme()==null?"":uri.getScheme()) ||
                uri.getHost()==null || uri.getUserInfo()!=null || uri.getFragment()!=null ||
                (uri.getPort()!=-1 && uri.getPort()!=("https".equals(uri.getScheme())?443:80)))
            throw new ApprovalException("JAR 地址格式无效");
        String manifestText=decodeApprovalManifest(readApprovalManifest(APPROVED.resolve("manifest.json")));
        JsonObject known;
        try { known=JsonParser.parseString(manifestText).getAsJsonObject(); }
        catch(JsonParseException | IllegalStateException ex) {
            throw new ApprovalException("JAR 审批清单 JSON 无效");
        }
        String hash=str(known,url);
        if (!known.has(url)) {
            if (originalSha256.isBlank())
                throw new ApprovalException("JAR 原始地址尚未获批准（需审核后加入 manifest.json）");
            if (!originalSha256.matches("[0-9a-f]{64}"))
                throw new ApprovalException("JAR 原始 SHA-256 格式无效");
            // The authenticated app computes SHA-256 from actually fetched bytes.
            // Never trust subscription MD5, filename, or a claimed hash in JSON.
            // A matching reviewed local JVM artifact needs no additional URL entry.
            hash=originalSha256;
            if (!containsApprovedHash(known,hash)) {
                Path originals=APPROVED.resolve("original-sha256.json");
                if (Files.notExists(originals,LinkOption.NOFOLLOW_LINKS))
                    throw new ApprovalException("新 JAR 未审核或缺少旧版 DEX 原始摘要记录");
                JsonObject reviewed;
                try { reviewed=JsonParser.parseString(decodeApprovalManifest(readApprovalManifest(originals))).getAsJsonObject(); }
                catch(JsonParseException | IllegalStateException ex) {
                    throw new ApprovalException("JAR 原始 SHA-256 索引 JSON 无效");
                }
                hash=str(reviewed,originalSha256);
                if (!hash.matches("[0-9a-f]{64}") || !containsApprovedHash(known,hash))
                    throw new ApprovalException("新 JAR 未审核或对应审批已撤销");
            }
        }
        if (!hash.matches("[0-9a-f]{64}"))
            throw new ApprovalException("JAR 审批清单中的 SHA-256 格式无效");
        Path jar=APPROVED.resolve(hash+".jar");
        String jarLabel="已批准 JAR 的本地文件";
        checkApprovalFile(jar,jarLabel,MAX_JAR);
        MessageDigest digest=MessageDigest.getInstance("SHA-256");
        try(InputStream in=Files.newInputStream(jar,StandardOpenOption.READ,LinkOption.NOFOLLOW_LINKS)) {
            byte[] b=new byte[16384]; int n; long total=0;
            while((n=in.read(b))!=-1) {
                total+=n;
                if (total>MAX_JAR) throw new ApprovalException(jarLabel+"超出大小限制");
                digest.update(b,0,n);
            }
        } catch(ApprovalException ex) { throw ex; }
        catch(IOException ex) { throw approvalIoError(jarLabel,ex); }
        catch(SecurityException ex) { throw new ApprovalException(jarLabel+"无读取权限"); }
        if (!HexFormat.of().formatHex(digest.digest()).equals(hash))
            throw new ApprovalException("已批准 JAR 的 SHA-256 与清单不一致");
        return jar;
    }
    static synchronized Map<String,Object> register(JsonObject site, boolean probe) {
        String key=str(site,"key"),name=str(site,"name"),api=str(site,"api"),url=str(site,"jarUrl"),ext=str(site,"ext");
        if (!key.matches("s_[0-9a-f]{64}") || !api.matches("csp_[A-Za-z0-9_$]{1,160}") || name.isBlank() ||
                name.length()>250 || ext.length()>32768 || url.length()>4096)
            return result(key,name,false,"站点格式不支持");
        try {
            JsonObject old=saved.get(key);
            if(old!=null && str(site,"originalSha256").isEmpty() && !str(old,"originalSha256").isEmpty()) {
                JsonObject candidate=site.deepCopy();
                candidate.addProperty("originalSha256",str(old,"originalSha256"));
                if(candidate.equals(old)) site=candidate;
            }
            Path jar;
            try { jar=approvedJar(url,str(site,"originalSha256")); }
            catch(ApprovalException ex) {return result(key,name,false,ex.getMessage());}
            catch(Exception ex) {return result(key,name,false,"JAR 审批文件读取失败");}
            SiteHolder holder=registry.get(key);
            if (holder!=null && !site.equals(saved.get(key))) return result(key,name,false,"站点标识冲突");
            if (holder==null) {
                if(saved.size()>=MAX_SITES) return result(key,name,false,"网关站点数已达上限");
                registry.register(List.of(new SiteBean(key,name,api,jar.toString(),ext)));
                holder=registry.get(key);
                if(holder==null || holder.getJarFile()==null) return result(key,name,false,"JAR 转换失败");
                saved.put(key,site.deepCopy());
            }
            if(probe) holder.spider();
            boolean ready=holder.isReady()&&!holder.isUnavailable();
            return result(key,name,ready,ready?"":"Spider 初始化失败或尚未加载");
        } catch(Exception ex) {return result(key,name,false,"Spider 加载失败");}
    }
    static synchronized List<Map<String,Object>> registration(JsonArray sites) throws IOException {
        if(sites.size()>MAX_SITES) throw new IOException();
        List<Map<String,Object>> results=new ArrayList<>();
        for(JsonElement el:sites) if(el.isJsonObject()) results.add(register(el.getAsJsonObject(),true));
        // Keep all previous valid site registrations; no replacement of other subscriptions.
        Path temp=Files.createTempFile(STATE,"sites-",".json");
        Files.writeString(temp,JSON.toJson(saved.values()));
        Files.move(temp,STATE.resolve("sites.json"),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
        return results;
    }
    // Never log raw exception messages, search text, URLs, credentials or ext.
    static final ThreadLocal<String> pluginFailure = new ThreadLocal<>();
    public static String failureType(Throwable t) {
        if (t==null) return "unknown";
        for (int i=0;i<8 && t.getCause()!=null;i++) t=t.getCause();
        String type=t.getClass().getName();
        if(!type.matches("[a-zA-Z0-9_.$]{1,160}")) type="other";
        if ((t instanceof NoClassDefFoundError || t instanceof ClassNotFoundException)
            && t.getMessage()!=null && t.getMessage().matches("(android|androidx|org|com|okhttp3)[./][a-zA-Z0-9_./$]{1,140}"))
            type+=" missing="+t.getMessage();
        return type;
    }
    public static void recordFailure(Throwable t) {
        if(pluginFailure.get()!=null) pluginFailure.set(failureType(t));
    }
    static void handle(HttpExchange e) throws IOException {
        long start=System.nanoTime();
        String trace=null, outcome="interrupted";
        try {
            String path=e.getRequestURI().getPath(),method=e.getRequestMethod();
            if ("/health".equals(path)&&"GET".equals(method)){send(e,200,Map.of("ok",true));return;}
            if (!authorized(e)){send(e,403,Map.of("error","forbidden"));return;}
            if ("/api/lunatv/register".equals(path)&&"POST".equals(method)) {
                byte[] body=e.getRequestBody().readNBytes(MAX_BODY+1);
                if(body.length>MAX_BODY){send(e,413,Map.of("error","too_large"));return;}
                JsonArray sites=JsonParser.parseString(new String(body,StandardCharsets.UTF_8)).getAsJsonObject().getAsJsonArray("sites");
                send(e,200,Map.of("sites",registration(sites)));return;
            }
            if ("/api/sites".equals(path)&&"GET".equals(method)) {
                List<Map<String,Object>> items=new ArrayList<>();
                synchronized(LunaGateway.class) {
                    for(JsonObject site:saved.values()){
                        SiteHolder h=registry.get(str(site,"key"));
                        boolean ready=h!=null&&h.isReady()&&!h.isUnavailable();
                        items.add(result(str(site,"key"),str(site,"name"),ready,ready?"":"尚未加载"));
                    }
                }
                send(e,200,items);return;
            }
            if ("GET".equals(method)&&path.matches("/api/spider/s_[0-9a-f]{64}")) {
                String key=path.substring("/api/spider/".length());
                SiteHolder h=registry.get(key);

                Map<String,String> q=new HashMap<>();
                String query=e.getRequestURI().getRawQuery();
                if(query!=null&&query.length()<=16384)for(String part:query.split("&")){
                    int i=part.indexOf('=');
                    if(i>0)q.put(URLDecoder.decode(part.substring(0,i),StandardCharsets.UTF_8),URLDecoder.decode(part.substring(i+1),StandardCharsets.UTF_8));
                }
                String action=q.getOrDefault("do","");
                if(!Set.of("search","detail","player").contains(action)){send(e,400,Map.of("error","invalid_action"));return;}
                if ("search".equals(action)) {
                    String api=h==null?"unknown":h.getBean().api;
                    trace="TVBox search site="+key.substring(0,14)+" api="+api+" request="+Long.toHexString(start);
                    pluginFailure.set("none");
                    System.out.println(trace+" start");
                }
                if(h==null){outcome="unknown_site";send(e,404,Map.of("error","unknown_site"));return;}
                outcome="site_not_ready";
                if(h.spider()==null||h.isUnavailable()){send(e,503,Map.of("error","site_not_ready"));return;}
                q.putIfAbsent("pg","1");
                String data;
                try {
                    data=h.doAction(action,q);
                    // Only retry when the plugin supplies two distinct overloads.
                    // The base class already delegates paged searches to the legacy one.
                    if ("search".equals(action) && "1".equals(q.get("pg")) &&
                        (data==null || data.isBlank())) {
                        var plugin=h.spider();
                        Class<?> type=plugin.getClass();
                        Class<?> base=com.github.catvod.crawler.Spider.class;
                        if (type.getMethod("searchContent",String.class,boolean.class,String.class).getDeclaringClass()!=base &&
                            type.getMethod("searchContent",String.class,boolean.class).getDeclaringClass()!=base) {
                            data=plugin.searchContent(q.getOrDefault("key",q.getOrDefault("wd","")),false);
                        }
                    }
                } catch (Exception | LinkageError ex) {
                    Throwable cause=ex;
                    for(int i=0;i<8 && cause.getCause()!=null;i++) cause=cause.getCause();
                    String code=cause instanceof LinkageError ? "plugin_dependency" :
                        cause instanceof UnknownHostException ? "plugin_dns" :
                        cause instanceof java.net.SocketTimeoutException ? "plugin_timeout" :
                        cause instanceof javax.net.ssl.SSLException ? "plugin_tls" :
                        cause instanceof IOException ? "plugin_io" : "plugin_exception";
                    outcome=code;
                    recordFailure(cause);
                    send(e,502,Map.of("error",code));return;
                }
                if(data==null||data.isBlank()){outcome="plugin_empty";send(e,502,Map.of("error","plugin_empty"));return;}
                if(data.length()>MAX_BODY){outcome="plugin_oversize";send(e,502,Map.of("error","plugin_oversize"));return;}
                JsonElement result;
                try {
                    result=JsonParser.parseString(data);
                    if("search".equals(action)){
                        if(result.isJsonPrimitive() && result.getAsJsonPrimitive().isString())
                            result=JsonParser.parseString(result.getAsString());
                        if(result.isJsonArray()){
                            JsonObject wrapper=new JsonObject();
                            wrapper.add("list",result);
                            result=wrapper;
                        }
                    }
                } catch(JsonParseException ex){outcome="plugin_json";send(e,502,Map.of("error","plugin_json"));return;}
                if(trace!=null) {
                    JsonElement list=result.isJsonObject()?result.getAsJsonObject().get("list"):null;
                    outcome=list!=null && list.isJsonArray()?"items="+list.getAsJsonArray().size():"no_list";
                }
                send(e,200,result);return;
            }
            send(e,404,Map.of("error","not_found"));
        } catch(Exception ex){send(e,400,Map.of("error","gateway_request_failed"));}
        finally{
            if(trace!=null) {
                System.out.println(trace+" end status="+e.getResponseCode()+" result="+outcome+
                    " cause="+pluginFailure.get()+" ms="+(System.nanoTime()-start)/1000000);
                pluginFailure.remove();
            }
            e.close();
        }
    }
}


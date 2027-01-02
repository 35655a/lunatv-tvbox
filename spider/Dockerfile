# Build only reviewed source, using pinned upstream revision and Maven Central.
FROM eclipse-temurin:21-jdk AS build
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /upstream
RUN git init && git remote add origin https://github.com/honey52160/mytvbox.git && git fetch --depth 1 origin db787fdcb2a0a131a732aa8eb6de568beef60607 && git checkout --detach FETCH_HEAD
WORKDIR /upstream/tvbox-spider-server
# Do not include upstream's prebuilt jars, cached plugins, configs or class files.
RUN mv libs /tmp/upstream-libs && mkdir libs \
 && MAVEN_MIRROR=https://repo.maven.apache.org/maven2 MAVEN_CENTRAL=https://repo.maven.apache.org/maven2 LOCAL_M2=/tmp/empty bash tools/fetch-deps.sh \
 && curl -fsSL https://repo.maven.apache.org/maven2/org/mozilla/rhino/1.7.14/rhino-1.7.14.jar -o libs/rhino-1.7.14.jar
COPY LunaGateway.java src/com/github/catvod/host/LunaGateway.java
COPY compat/ src/
COPY compat-host.sh /tmp/compat-host.sh
COPY CompatCheck.java /tmp/CompatCheck.java
RUN sh /tmp/compat-host.sh
# Keep the underlying exception category even when a plugin swallows it.
RUN sed -i 's/"invokeInit skipped: " + e);/"invokeInit skipped: " + com.github.catvod.host.LunaGateway.failureType(e));/' src/com/github/catvod/crawler/JarLoader.java \
 && sed -i '/public static void log(Throwable th) {/a\        com.github.catvod.host.LunaGateway.recordFailure(th);' src/com/github/catvod/crawler/SpiderDebug.java \
 && grep -q 'LunaGateway.failureType' src/com/github/catvod/crawler/JarLoader.java \
 && grep -q 'LunaGateway.recordFailure' src/com/github/catvod/crawler/SpiderDebug.java
# Preserve platform TLS verification rather than upstream trust-all behavior.
RUN sed -i '/^[[:space:]]*setOkHttpSsl(builder);/d' src/com/github/catvod/net/OkHttp.java \
 && mkdir -p /compiled \
 && find src -name '*.java' > /tmp/sources \
 && javac -proc:none --add-modules jdk.httpserver -encoding UTF-8 -cp 'libs/*:libs/dex2jar/*' -d /compiled @/tmp/sources
RUN javac -proc:none -cp /compiled -d /tmp /tmp/CompatCheck.java && java -cp /tmp:/compiled CompatCheck
FROM eclipse-temurin:21-jdk
WORKDIR /app
COPY --from=build /compiled /app/build/classes
COPY --from=build /upstream/tvbox-spider-server/libs /app/libs
COPY --from=build /upstream/LICENSE /app/LICENSE-upstream
# Package the offline operator tool; the long-running gateway never writes /approved.
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=0555 approve_jar.py /app/tools/approve_jar.py
RUN mkdir -p /app/plugins /state /approved && chown 10001:10001 /app/plugins /state
USER 10001:10001
EXPOSE 9978
CMD ["java","-Xmx768m","--add-modules","jdk.httpserver","-Dfile.encoding=UTF-8","-Dtvbox.home=/app","-cp","/app/build/classes:/app/libs/*","com.github.catvod.host.LunaGateway"]

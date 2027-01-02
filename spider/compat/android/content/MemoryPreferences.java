package android.content;
import java.util.HashMap;
import java.util.Map;
// Process-local preferences. Never resolve a plugin-supplied name as a file path.
final class MemoryPreferences implements SharedPreferences {
    private final Map<String,Object> values = new HashMap<>();
    public synchronized boolean getBoolean(String k,boolean d){return values.get(k) instanceof Boolean v?v:d;}
    public synchronized long getLong(String k,long d){return values.get(k) instanceof Long v?v:d;}
    public synchronized int getInt(String k,int d){return values.get(k) instanceof Integer v?v:d;}
    public synchronized String getString(String k,String d){return values.get(k) instanceof String v?v:d;}
    public Editor edit(){
        return new Editor(){
            private final Map<String,Object> pending=new HashMap<>();
            public Editor putLong(String k,long v){pending.put(k,v);return this;}
            public Editor putInt(String k,int v){pending.put(k,v);return this;}
            public Editor putString(String k,String v){pending.put(k,v);return this;}
            public Editor putBoolean(String k,boolean v){pending.put(k,v);return this;}
            public Editor remove(String k){pending.put(k,null);return this;}
            public boolean commit(){apply();return true;}
            public void apply(){
                synchronized(MemoryPreferences.this){
                    pending.forEach((k,v)->{if(v==null) values.remove(k); else values.put(k,v);});
                    pending.clear();
                }
            }
        };
    }
}

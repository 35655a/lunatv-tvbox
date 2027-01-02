package android.content;
public interface SharedPreferences {
    boolean getBoolean(String key, boolean fallback);
    long getLong(String key, long fallback);
    int getInt(String key, int fallback);
    String getString(String key, String fallback);
    Editor edit();
    interface Editor {
        Editor putLong(String key,long value);
        Editor putInt(String key,int value);
        Editor putString(String key,String value);
        Editor putBoolean(String key,boolean value);
        Editor remove(String key);
        boolean commit();
        void apply();
    }
}

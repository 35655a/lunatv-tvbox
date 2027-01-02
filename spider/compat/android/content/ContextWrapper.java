package android.content;
public class ContextWrapper extends Context {
    private final Context base;
    public ContextWrapper(){this(new Context());}
    public ContextWrapper(Context base){this.base=base;}
    public Context getBaseContext(){return base;}
}

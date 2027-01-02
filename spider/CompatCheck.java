import android.app.Application;
import android.content.Context;
import android.webkit.WebView;
public class CompatCheck {
    public static void main(String[] args) throws Exception {
        Context c=new Application();
        if(new WebView(c).getSettings().getUserAgentString().isBlank()) throw new AssertionError();
        c.getSharedPreferences("sample",0).edit().putLong("v",42L).apply();
        if(c.getSharedPreferences("sample",0).getLong("v",0)!=42L ||
           c.getSharedPreferences("other",0).getLong("v",0)!=0L) throw new AssertionError();
        if(c.getResources().getDisplayMetrics().widthPixels<1) throw new AssertionError();
        if(!(c instanceof android.content.ContextWrapper)) throw new AssertionError();
        System.out.println("PASS Java compatibility contracts");
    }
}

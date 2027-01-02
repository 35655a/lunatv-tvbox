package android.webkit;
import android.content.Context;
// Metadata only. No browser engine, scripting, or network access.
public final class WebView {
    private final WebSettings settings = new WebSettings();
    public WebView(Context context) {}
    public WebSettings getSettings() { return settings; }
}

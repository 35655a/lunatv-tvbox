#!/bin/sh
set -eu
cd src/android
sed -i '/public class Context {/a\    private final java.util.Map<String,SharedPreferences> prefs = new java.util.HashMap<>();\n    public synchronized SharedPreferences getSharedPreferences(String name, int mode){return prefs.computeIfAbsent(name,k->new MemoryPreferences());}\n    public android.content.pm.PackageManager getPackageManager(){return new android.content.pm.PackageManager();}' content/Context.java
sed -i 's/extends Context {/extends android.content.ContextWrapper {/' app/Activity.java app/Application.java
sed -i 's/\bDisplayMetrics\b/android.util.DisplayMetrics/g' content/res/Resources.java

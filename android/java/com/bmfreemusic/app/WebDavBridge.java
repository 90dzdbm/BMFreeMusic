package com.bmfreemusic.app;

import android.content.Context;

interface WebDavBridge {
    interface Listener {
        void onResult(String requestId, String result);
    }

    String status();
    String configure(String payload);
    String disconnect();
    void request(String requestId, String method, String name, String options);
    void cancel(String requestId);
    void close();

    static WebDavBridge create(Context context, Listener listener) {
        try {
            Class<?> type = Class.forName("com.bmfreemusic.app.AndroidWebDav");
            return (WebDavBridge) type.getDeclaredConstructor(Context.class, Listener.class)
                    .newInstance(context, listener);
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            return null;
        }
    }
}

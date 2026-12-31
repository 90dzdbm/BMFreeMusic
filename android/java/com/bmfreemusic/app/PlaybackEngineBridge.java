package com.bmfreemusic.app;

import android.content.Context;

/** Implemented by the Gradle Media3 source set. The compatibility APK has no native engine. */
interface PlaybackEngineBridge {
    interface Listener {
        void onSnapshot(String snapshot);
    }

    void connect();
    void command(String message);
    void disconnect();

    static PlaybackEngineBridge create(Context context, Listener listener) {
        try {
            Class<?> type = Class.forName("com.bmfreemusic.app.Media3PlaybackController");
            return (PlaybackEngineBridge) type
                    .getDeclaredConstructor(Context.class, Listener.class).newInstance(context, listener);
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            return null;
        }
    }
}

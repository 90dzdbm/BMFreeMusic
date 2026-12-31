package com.bmfreemusic.app;

import android.content.Context;
import java.io.IOException;
import java.io.OutputStream;

interface PrivateLibraryBridge {
    void invoke(String id, String action, String args, WebDavBridge.Listener callback);
    boolean serve(String token, String method, String range, OutputStream out) throws IOException;

    static PrivateLibraryBridge create(Context context) {
        try {
            return (PrivateLibraryBridge) Class.forName("com.bmfreemusic.app.AndroidPrivateLibrary")
                    .getDeclaredConstructor(Context.class).newInstance(context);
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            return null;
        }
    }
}

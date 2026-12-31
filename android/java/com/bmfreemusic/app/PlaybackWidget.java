package com.bmfreemusic.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.widget.RemoteViews;

public class PlaybackWidget extends AppWidgetProvider {
    private static String title = "", artist = "";
    private static boolean playing;
    private static Bitmap artwork;
    private static boolean rendered;

    public static final class Wide extends PlaybackWidget { }

    static void initialize(Context context) {
        if (!rendered) update(context, "", "", false, null);
    }

    static void update(Context context, String name, String performer, boolean active, Bitmap cover) {
        if (rendered && title.equals(name) && artist.equals(performer) && playing == active && artwork == cover) return;
        rendered = true;
        title = name;
        artist = performer;
        playing = active;
        artwork = cover;
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (Class<?> provider : new Class<?>[]{PlaybackWidget.class, Wide.class}) {
            ComponentName component = new ComponentName(context, provider);
            for (int id : manager.getAppWidgetIds(component)) render(context, manager, id, provider);
        }
    }

    static boolean hasInstances(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        return manager.getAppWidgetIds(new ComponentName(context, PlaybackWidget.class)).length > 0
                || manager.getAppWidgetIds(new ComponentName(context, Wide.class)).length > 0;
    }

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) render(context, manager, id, getClass());
        refreshNativeArtwork();
    }

    @Override public void onDeleted(Context context, int[] ids) { refreshNativeArtwork(); }

    private static void refreshNativeArtwork() {
        try {
            Class.forName("com.bmfreemusic.app.Media3PlaybackService").getMethod("refreshWidget").invoke(null);
        } catch (ReflectiveOperationException ignored) { }
    }

    private static void render(Context context, AppWidgetManager manager, int id, Class<?> provider) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.playback_widget);
        views.setTextViewText(R.id.widget_title, title.isEmpty() ? "打开 BM Free Music" : title);
        views.setTextViewText(R.id.widget_artist, artist);
        views.setImageViewResource(R.id.widget_toggle, playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play);
        if (artwork == null) views.setImageViewResource(R.id.widget_cover, R.mipmap.ic_launcher);
        else {
            int edge = Math.max(artwork.getWidth(), artwork.getHeight());
            float scale = Math.min(1f, 96f / edge);
            views.setImageViewBitmap(R.id.widget_cover, Bitmap.createScaledBitmap(artwork,
                    Math.max(1, Math.round(artwork.getWidth() * scale)),
                    Math.max(1, Math.round(artwork.getHeight() * scale)), true));
        }
        Intent open = new Intent(context, MainActivity.class)
                .setAction("com.bmfreemusic.app.WIDGET_OPEN")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openApp = PendingIntent.getActivity(context, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.widget_cover, openApp);
        views.setOnClickPendingIntent(R.id.widget_title, openApp);
        int[] buttons = { R.id.widget_previous, R.id.widget_toggle, R.id.widget_next };
        String[] commands = { "prev", "toggle", "next" };
        for (int i = 0; i < buttons.length; i++) {
            Intent command = new Intent(context, provider).setAction("com.bmfreemusic.app.WIDGET_" + commands[i]);
            PendingIntent pending = PendingIntent.getBroadcast(context, i + 1, command,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            views.setOnClickPendingIntent(buttons[i], title.isEmpty() ? openApp : pending);
        }
        manager.updateAppWidget(id, views);
    }

    @Override public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        String action = intent.getAction();
        if (action == null || !action.startsWith("com.bmfreemusic.app.WIDGET_")) return;
        String command = action.substring("com.bmfreemusic.app.WIDGET_".length());
        if (!"prev".equals(command) && !"toggle".equals(command) && !"next".equals(command)) return;
        if (PlaybackService.dispatchWidget(command)) return;
        try {
            Class<?> nativeService = Class.forName("com.bmfreemusic.app.Media3PlaybackService");
            if (Boolean.TRUE.equals(nativeService.getMethod("dispatchWidget", String.class).invoke(null, command))) return;
        } catch (ReflectiveOperationException ignored) { }
        update(context, "", "", false, null);
        Intent open = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(open);
    }
}

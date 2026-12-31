package com.bmfreemusic.app;

import android.app.PendingIntent;
import android.content.Intent;
import android.os.Bundle;
import android.view.KeyEvent;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSession.MediaItemsWithStartPosition;
import androidx.media3.session.LibraryResult;
import androidx.media3.session.MediaLibraryService;
import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.common.util.concurrent.ListeningExecutorService;
import com.google.common.util.concurrent.MoreExecutors;
import java.util.List;
import java.util.concurrent.Executors;
import androidx.media3.session.SessionCommand;

/** The service owns playback independently of Activity and renderer lifetimes. */
public final class Media3PlaybackService extends MediaLibraryService {
    static final String QUEUE_KEY_COMMAND = "com.bmfreemusic.app.QUEUE_KEY";
    private static Media3PlaybackService active;
    private MediaLibrarySession session;
    private final java.util.concurrent.ExecutorService artworkWorker = Executors.newSingleThreadExecutor();
    private java.util.concurrent.Future<?> artworkTask;
    private android.net.Uri artworkUri;
    private android.graphics.Bitmap artworkBitmap;

    private CarMediaCatalog catalog;
    private final ListeningExecutorService catalogWorker =
            MoreExecutors.listeningDecorator(Executors.newSingleThreadExecutor());
    private ExoPlayer player;

    @Override public void onCreate() {
        super.onCreate();
        active = this;
        catalog = new CarMediaCatalog(this);
        player = new ExoPlayer.Builder(this)
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_LOCAL)
                .build();
        PendingIntent show = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        session = new MediaLibrarySession.Builder(this, player, new MediaLibrarySession.Callback() {
                    @Override public ListenableFuture<LibraryResult<MediaItem>> onGetLibraryRoot(
                            MediaLibrarySession session, MediaSession.ControllerInfo browser, LibraryParams params) {
                        return Futures.immediateFuture(LibraryResult.ofItem(
                                CarMediaCatalog.folder(CarMediaCatalog.ROOT, "歌单"), params));
                    }

                    @Override public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetChildren(
                            MediaLibrarySession session, MediaSession.ControllerInfo browser, String parentId,
                            int page, int pageSize, LibraryParams params) {
                        return catalogWorker.submit(() -> LibraryResult.ofItemList(catalog.children(parentId), params));
                    }

                    @Override public ListenableFuture<List<MediaItem>> onAddMediaItems(MediaSession session,
                            MediaSession.ControllerInfo controller, List<MediaItem> items) {
                        if (getPackageName().equals(controller.getPackageName())) {
                            return Futures.immediateFuture(items);
                        }
                        return catalogWorker.submit(() -> {
                            if (items.size() != 1) throw new IllegalArgumentException("Invalid car selection");
                            MediaItemsWithStartPosition resolved = catalog.resolvePlaylist(
                                    items.get(0).mediaId, C.TIME_UNSET);
                            if (resolved.mediaItems.isEmpty()) throw new IllegalArgumentException("Unavailable car item");
                            return ImmutableList.of(resolved.mediaItems.get(resolved.startIndex));
                        });
                    }

                    @Override public ListenableFuture<MediaItemsWithStartPosition> onSetMediaItems(
                            MediaSession session, MediaSession.ControllerInfo controller, List<MediaItem> items,
                            int startIndex, long startPositionMs) {
                        if (getPackageName().equals(controller.getPackageName())) {
                            return Futures.immediateFuture(new MediaItemsWithStartPosition(
                                    items, startIndex, startPositionMs));
                        }
                        return catalogWorker.submit(() -> {
                            int selection = startIndex == C.INDEX_UNSET ? 0 : startIndex;
                            if (selection < 0 || selection >= items.size()) {
                                throw new IllegalArgumentException("Invalid car selection");
                            }
                            MediaItemsWithStartPosition resolved = catalog.resolvePlaylist(
                                    items.get(selection).mediaId, startPositionMs);
                            if (resolved.mediaItems.isEmpty()) throw new IllegalArgumentException("Unavailable car item");
                            return resolved;
                        });
                    }

                    @Override public boolean onMediaButtonEvent(MediaSession mediaSession,
                            MediaSession.ControllerInfo sender, Intent intent) {
                        KeyEvent key = intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                        if (key == null) return false;
                        String action;
                        switch (key.getKeyCode()) {
                            case KeyEvent.KEYCODE_MEDIA_NEXT: action = "next"; break;
                            case KeyEvent.KEYCODE_MEDIA_PREVIOUS: action = "previous"; break;
                            default: return false;
                        }
                        MediaItem current = player.getCurrentMediaItem();
                        if (current != null && current.mediaId.startsWith("bmfm:track:")) return false;
                        if ("next".equals(action) && player.hasNextMediaItem()) return false;

                        for (MediaSession.ControllerInfo receiver : mediaSession.getConnectedControllers()) {
                            if (!getPackageName().equals(receiver.getPackageName())) continue;
                            if (key.getAction() == KeyEvent.ACTION_DOWN && key.getRepeatCount() == 0) {
                                Bundle args = new Bundle();
                                args.putString("action", action);
                                if (player.getCurrentMediaItem() != null) {
                                    args.putString("id", player.getCurrentMediaItem().mediaId);
                                }
                                mediaSession.sendCustomCommand(receiver, new SessionCommand(
                                        QUEUE_KEY_COMMAND, Bundle.EMPTY), args);
                            }
                            return true;
                        }
                        return false;
                    }
                }).setSessionActivity(show).build();
        player.addListener(new androidx.media3.common.Player.Listener() {
            @Override public void onEvents(androidx.media3.common.Player source,
                    androidx.media3.common.Player.Events events) {
                updateWidgetArtwork();
            }
        });

    }

    public static void refreshWidget() {
        if (active != null) active.updateWidgetArtwork();
    }

    private void updateWidgetArtwork() {
        androidx.media3.common.MediaMetadata metadata = player.getMediaMetadata();
        android.net.Uri uri = PlaybackWidget.hasInstances(this) ? metadata.artworkUri : null;
        if (!java.util.Objects.equals(uri, artworkUri)) {
            artworkUri = uri;
            artworkBitmap = null;
            if (artworkTask != null) artworkTask.cancel(true);
            if (uri != null) artworkTask = artworkWorker.submit(() -> {
                android.graphics.Bitmap bitmap = loadWidgetArtwork(uri);
                new android.os.Handler(getMainLooper()).post(() -> {
                    if (active != this || !uri.equals(artworkUri)) return;
                    artworkBitmap = bitmap;
                    publishWidget();
                });
            });
        }
        publishWidget();
    }

    private android.graphics.Bitmap loadWidgetArtwork(android.net.Uri uri) {
        java.net.HttpURLConnection connection = null;
        try {
            connection = (java.net.HttpURLConnection) new java.net.URL(uri.toString())
                    .openConnection(java.net.Proxy.NO_PROXY);
            connection.setConnectTimeout(4000);
            connection.setReadTimeout(4000);
            connection.setInstanceFollowRedirects(false);
            try (java.io.InputStream input = connection.getInputStream()) {
                java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
                byte[] buffer = new byte[4096];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (Thread.currentThread().isInterrupted() || output.size() + count > 512 * 1024) return null;
                    output.write(buffer, 0, count);
                }
                byte[] bytes = output.toByteArray();
                byte[] thumbnail = CoverCache.thumbnail(bytes, 96);
                return thumbnail == null ? null : android.graphics.BitmapFactory.decodeByteArray(thumbnail, 0, thumbnail.length);
            }
        } catch (Exception ignored) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void publishWidget() {
        androidx.media3.common.MediaMetadata metadata = player.getMediaMetadata();
        PlaybackWidget.update(this,
                metadata.title == null ? "" : metadata.title.toString(),
                metadata.artist == null ? "" : metadata.artist.toString(), player.isPlaying(), artworkBitmap);
    }

    public static boolean dispatchWidget(String command) {
        Media3PlaybackService service = active;
        if (service == null || service.player.getCurrentMediaItem() == null) return false;
        ExoPlayer player = service.player;
        if ("toggle".equals(command)) {
            if (player.getPlayWhenReady() && player.getPlaybackState() != androidx.media3.common.Player.STATE_ENDED) player.pause();
            else {
                if (player.getPlaybackState() == androidx.media3.common.Player.STATE_ENDED) player.seekTo(0);
                player.play();
            }
            return true;
        }
        int key = "next".equals(command) ? KeyEvent.KEYCODE_MEDIA_NEXT : KeyEvent.KEYCODE_MEDIA_PREVIOUS;
        return playerOperation(service, key);
    }

    private static boolean playerOperation(Media3PlaybackService service, int key) {
        MediaItem current = service.player.getCurrentMediaItem();
        boolean next = key == KeyEvent.KEYCODE_MEDIA_NEXT;
        if (current.mediaId.startsWith("bmfm:track:") || (next && service.player.hasNextMediaItem())) {
            if (next) service.player.seekToNextMediaItem();
            else service.player.seekToPreviousMediaItem();
            return true;
        }
        for (MediaSession.ControllerInfo receiver : service.session.getConnectedControllers()) {
            if (!service.getPackageName().equals(receiver.getPackageName())) continue;
            Bundle args = new Bundle();
            args.putString("action", next ? "next" : "previous");
            args.putString("id", current.mediaId);
            service.session.sendCustomCommand(receiver, new SessionCommand(QUEUE_KEY_COMMAND, Bundle.EMPTY), args);
            return true;
        }
        return false;
    }

    @Override public MediaLibrarySession onGetSession(MediaSession.ControllerInfo info) {
        return getPackageName().equals(info.getPackageName()) || info.isTrusted() ? session : null;
    }

    @Override public void onDestroy() {
        active = null;
        artworkWorker.shutdownNow();
        PlaybackWidget.update(this, "", "", false, null);
        if (session != null) session.release();
        if (player != null) player.release();
        catalogWorker.submit(catalog::close);
        catalogWorker.shutdown();
        session = null;
        player = null;
        super.onDestroy();
    }
}

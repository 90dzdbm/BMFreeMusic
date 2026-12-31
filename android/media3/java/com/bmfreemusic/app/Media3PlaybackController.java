package com.bmfreemusic.app;

import android.content.ComponentName;
import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionResult;
import com.google.common.util.concurrent.Futures;

import com.google.common.util.concurrent.ListenableFuture;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Main-thread controller. Events report a complete snapshot and the identity of the loaded item. */
public final class Media3PlaybackController implements PlaybackEngineBridge {
    private final Context context;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private ListenableFuture<MediaController> connection;
    private MediaController controller;
    private long revision;
    private String clientId = "";
    private long commandSequence;
    private final Set<String> retiredClients = new HashSet<>();
    private final Runnable progress = new Runnable() {
        @Override public void run() {
            if (controller == null) return;
            if (controller.isPlaying()) publish();
            main.postDelayed(this, 500);
        }
    };

    public Media3PlaybackController(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
    }

    @Override public void connect() {
        if (controller != null) { publish(); return; }
        if (connection != null) return;
        SessionToken token = new SessionToken(context, new ComponentName(context, Media3PlaybackService.class));
        ListenableFuture<MediaController> pending = new MediaController.Builder(context, token)
                .setListener(new MediaController.Listener() {
                    @Override public ListenableFuture<SessionResult> onCustomCommand(MediaController sender,
                            SessionCommand command, Bundle args) {
                        if (!Media3PlaybackService.QUEUE_KEY_COMMAND.equals(command.customAction)
                                || sender != controller) {
                            return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_ERROR_NOT_SUPPORTED));
                        }
                        try {
                            listener.onSnapshot(new JSONObject().put("connected", true)
                                    .put("queueAction", args.getString("action"))
                                    .put("id", args.getString("id", "")).toString());
                        } catch (JSONException impossible) { }
                        return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS));
                    }
                }).buildAsync();
        connection = pending;
        pending.addListener(() -> {
            if (connection != pending) return;
            try {
                controller = pending.get();
                controller.addListener(new Player.Listener() {
                    @Override public void onEvents(Player player, Player.Events events) { publish(); }
                });
                main.post(progress);
                publish();
            } catch (Exception failure) {
                connection = null;
                listener.onSnapshot("{\"connected\":false}");
            }
        }, main::post);
    }

    @Override public void command(String message) {
        MediaController player = controller;
        if (player == null) return;
        try {
            JSONObject request = new JSONObject(message);
            String action = request.getString("action");
            if (!action.equals("stopAll") && !acceptCommand(request)) return;
            String id = request.optString("id");
            MediaItem current = player.getCurrentMediaItem();
            if (action.equals("load")) {
                Uri uri = Uri.parse(request.getString("url"));
                if (!allowed(uri) || id.isEmpty()) {
                    notifyError(id, "UNSUPPORTED_MEDIA_URI");
                    return;
                }
                Bundle extras = new Bundle();
                extras.putString("entryId", request.optString("entryId", ""));
                extras.putString("trackKey", request.optString("trackKey", ""));
                MediaMetadata metadata = new MediaMetadata.Builder()
                        .setTitle(request.optString("title"))
                        .setArtist(request.optString("artist"))
                        .setAlbumTitle(request.optString("album"))
                        .setArtworkUri(widgetArtwork(request.optString("artwork")))
                        .setExtras(extras).build();
                player.pause();
                MediaItem next = new MediaItem.Builder().setMediaId(id).setUri(uri).setMediaMetadata(metadata).build();
                player.setMediaItem(next, Math.max(0, request.optLong("positionMs", 0)));
                player.prepare();
            } else if (action.equals("volume")) {
                player.setVolume((float) Math.min(1, Math.max(0, request.getDouble("volume"))));
            } else if (action.equals("rate")) {
                player.setPlaybackSpeed((float) Math.min(2, Math.max(0.5, request.getDouble("rate"))));
            } else if (action.equals("stopAll")) {
                player.stop();
                player.clearMediaItems();
            } else if (current != null && current.mediaId.equals(id)) {
                Bundle extras = current.mediaMetadata.extras;
                String entryId = request.optString("entryId");
                String currentEntryId = current.mediaId.startsWith("bmfm:track:")
                        ? current.mediaId : extras == null ? "" : extras.getString("entryId", "");
                if (!entryId.isEmpty() && !entryId.equals(currentEntryId)) {
                    publish();
                    return;
                }
                switch (action) {
                    case "play":
                        if (player.getPlaybackState() == Player.STATE_ENDED) player.seekTo(0);
                        player.play();
                        break;
                    case "upcoming":
                        JSONArray tracks = request.getJSONArray("tracks");
                        java.util.List<MediaItem> upcoming = new java.util.ArrayList<>();
                        for (int i = 0; i < Math.min(12, tracks.length()); i++) {
                            JSONObject track = tracks.getJSONObject(i);
                            Uri local = Uri.parse(track.getString("url"));
                            if (!"content".equals(local.getScheme()) || !allowed(local)) break;
                            Bundle metadata = new Bundle();
                            metadata.putString("entryId", track.getString("entryId"));
                            metadata.putString("trackKey", track.getString("trackKey"));
                            metadata.putBoolean("nativeQueue", true);
                            upcoming.add(new MediaItem.Builder().setUri(local).setMediaId("native:" + track.getString("entryId"))
                                    .setMediaMetadata(new MediaMetadata.Builder()
                                            .setTitle(track.optString("title")).setArtist(track.optString("artist"))
                                            .setAlbumTitle(track.optString("album"))
                                            .setArtworkUri(widgetArtwork(track.optString("artwork"))).setExtras(metadata).build()).build());
                        }
                        int first = player.getCurrentMediaItemIndex() + 1;
                        int unchanged = 0;
                        while (unchanged < upcoming.size() && first + unchanged < player.getMediaItemCount()) {
                            MediaItem retained = player.getMediaItemAt(first + unchanged);
                            MediaItem requested = upcoming.get(unchanged);
                            if (!retained.mediaId.equals(requested.mediaId)
                                    || !java.util.Objects.equals(retained.localConfiguration, requested.localConfiguration)
                                    || !retained.mediaMetadata.equals(requested.mediaMetadata)) break;
                            unchanged++;
                        }
                        int changed = first + unchanged;
                        if (changed < player.getMediaItemCount()) player.removeMediaItems(changed, player.getMediaItemCount());
                        if (unchanged < upcoming.size()) player.addMediaItems(upcoming.subList(unchanged, upcoming.size()));
                        break;
                    case "pause": player.pause(); break;
                    case "seek": player.seekTo(Math.max(0, request.getLong("positionMs"))); break;
                    case "clear": player.stop(); player.clearMediaItems(); break;
                    default: return;
                }
            }
            publish();
        } catch (IllegalArgumentException | JSONException invalid) {
            publish();
        }
    }

    private boolean acceptCommand(JSONObject request) {
        String requestedClient = request.optString("clientId");
        long sequence = request.optLong("commandSequence", 0);
        if (requestedClient.isEmpty() || sequence <= 0 || retiredClients.contains(requestedClient)) return false;
        if (!requestedClient.equals(clientId)) {
            if (!clientId.isEmpty()) retiredClients.add(clientId);
            clientId = requestedClient;
            commandSequence = 0;
        }
        if (sequence <= commandSequence) return false;
        commandSequence = sequence;
        return true;
    }

    private Uri widgetArtwork(String value) {
        if (value.isEmpty() || value.length() > 4096) return null;
        Uri uri = Uri.parse(value);
        try {
            if ("http".equals(uri.getScheme()) && "127.0.0.1".equals(uri.getHost())
                    && "/api/img".equals(uri.getPath()) && uri.getPort() == LocalServer.forProcess(context).port) {
                return uri;
            }
        } catch (java.io.IOException ignored) { }
        return null;
    }

    private boolean allowed(Uri uri) {
        String scheme = uri.getScheme();
        if ("https".equals(scheme)) return uri.getHost() != null;
        if ("http".equals(scheme)) return "127.0.0.1".equals(uri.getHost());
        if (!"content".equals(scheme)) return false;
        for (android.content.UriPermission grant : context.getContentResolver().getPersistedUriPermissions()) {
            if (grant.isReadPermission() && grant.getUri().equals(uri)) return true;
        }
        return false;
    }

    private void notifyError(String id, String code) {
        try {
            listener.onSnapshot(new JSONObject().put("connected", true).put("revision", ++revision)
                    .put("clientId", clientId).put("commandSequence", commandSequence)
                    .put("id", id).put("error", code).toString());
        } catch (JSONException impossible) { }
    }

    private void publish() {
        if (controller == null) return;
        MediaItem item = controller.getCurrentMediaItem();
        Bundle extras = item == null ? null : item.mediaMetadata.extras;
        long duration = controller.getDuration();
        try {
            JSONObject snapshot = new JSONObject().put("connected", true).put("revision", ++revision)
                    .put("clientId", clientId).put("commandSequence", commandSequence)
                    .put("id", item == null ? "" : item.mediaId)
                    .put("entryId", extras == null ? "" : extras.getString("entryId", ""))
                    .put("trackKey", extras == null ? "" : extras.getString("trackKey", ""))
                    .put("playing", controller.isPlaying()).put("wantsPlay", controller.getPlayWhenReady())
                    .put("positionMs", Math.max(0, controller.getCurrentPosition()))
                    .put("rate", controller.getPlaybackParameters().speed)
                    .put("durationMs", duration == C.TIME_UNSET ? JSONObject.NULL : duration)
                    .put("ready", controller.getPlaybackState() == Player.STATE_READY)
                    .put("buffering", controller.getPlaybackState() == Player.STATE_BUFFERING)
                    .put("ended", controller.getPlaybackState() == Player.STATE_ENDED);
            if (extras != null && extras.getBoolean("nativeQueue")) snapshot.put("nativeQueue", true);
            if (item != null && item.mediaId.startsWith("bmfm:track:")) {
                snapshot.put("entryId", item.mediaId);
                JSONArray carQueue = new JSONArray();
                for (int index = 0; index < controller.getMediaItemCount(); index++) {
                    MediaItem queued = controller.getMediaItemAt(index);
                    Bundle metadata = queued.mediaMetadata.extras;
                    carQueue.put(new JSONObject().put("entryId", queued.mediaId)
                            .put("trackKey", metadata == null ? "" : metadata.getString("trackKey", "")));
                }
                snapshot.put("carQueue", carQueue);
            }
            if (controller.getPlayerError() != null) snapshot.put("error", controller.getPlayerError().getErrorCodeName());
            listener.onSnapshot(snapshot.toString());
        } catch (JSONException impossible) { }
    }

    @Override public void disconnect() {
        main.removeCallbacks(progress);
        if (connection != null) MediaController.releaseFuture(connection);
        connection = null;
        controller = null;
    }
}

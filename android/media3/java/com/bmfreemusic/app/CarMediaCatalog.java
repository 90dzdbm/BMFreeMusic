package com.bmfreemusic.app;

import android.content.Context;
import android.content.UriPermission;
import android.net.Uri;
import android.os.Bundle;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.session.MediaSession.MediaItemsWithStartPosition;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Android Auto exposes saved playlists with persistently granted local audio. */
final class CarMediaCatalog {
    static final String ROOT = "bmfm:playlists";
    private static final int DISPLAY_LIMIT = 100;
    private final Context context;
    private final LibraryDatabase database;

    CarMediaCatalog(Context context) {
        this.context = context;
        database = new LibraryDatabase(context);
    }

    void close() { database.close(); }

    private JSONObject state() throws JSONException {
        return new JSONObject(database.read()).optJSONObject("state");
    }

    static MediaItem folder(String id, String title) {
        return new MediaItem.Builder().setMediaId(id)
                .setMediaMetadata(new MediaMetadata.Builder().setTitle(title)
                        .setIsBrowsable(true).setIsPlayable(false).build()).build();
    }

    private Set<Uri> grants() {
        Set<Uri> granted = new HashSet<>();
        for (UriPermission permission : context.getContentResolver().getPersistedUriPermissions()) {
            if (permission.isReadPermission()) granted.add(permission.getUri());
        }
        return granted;
    }

    private List<MediaItem> tracks(JSONObject playlist, Set<Uri> grants, boolean includeUri) {
        List<MediaItem> items = new ArrayList<>();
        JSONArray rows = playlist.optJSONArray("tracks");
        if (rows == null) return items;
        for (int index = 0; index < rows.length() && items.size() < DISPLAY_LIMIT; index++) {
            JSONObject track = rows.optJSONObject(index);
            if (track == null || !"local".equals(track.optString("source"))) continue;
            JSONObject extra = track.optJSONObject("extra");
            if (extra == null) continue;
            Uri uri = Uri.parse(extra.optString("androidUri"));
            if (!"content".equals(uri.getScheme()) || !grants.contains(uri)) continue;
            String key = track.optString("key");
            if (key.isEmpty()) continue;
            String identity = playlist.optString("id") + "\n" + index + "\n" + key + "\n" + uri;
            String id = "bmfm:track:" + UUID.nameUUIDFromBytes(identity.getBytes(StandardCharsets.UTF_8));
            Bundle extras = new Bundle();
            extras.putString("trackKey", key);
            MediaItem.Builder item = new MediaItem.Builder().setMediaId(id)
                    .setMediaMetadata(new MediaMetadata.Builder().setTitle(track.optString("name"))
                            .setArtist(track.optString("artist")).setAlbumTitle(track.optString("album"))
                            .setIsBrowsable(false).setIsPlayable(true).setExtras(extras).build());
            if (includeUri) item.setUri(uri);
            items.add(item.build());
        }
        return items;
    }

    List<MediaItem> children(String parent) throws JSONException {
        JSONObject state = state();
        List<MediaItem> result = new ArrayList<>();
        if (state == null) return result;
        JSONArray playlists = state.optJSONArray("playlists");
        if (playlists == null) return result;
        Set<Uri> grants = grants();
        for (int i = 0; i < playlists.length() && result.size() < DISPLAY_LIMIT; i++) {
            JSONObject playlist = playlists.optJSONObject(i);
            if (playlist == null) continue;
            String id = "bmfm:playlist:" + playlist.optString("id");
            if (parent.equals(id)) return tracks(playlist, grants, false);
            if (ROOT.equals(parent) && !tracks(playlist, grants, false).isEmpty()) {
                result.add(folder(id, playlist.optString("name")));
            }
        }
        return result;
    }

    MediaItemsWithStartPosition resolvePlaylist(String selectedId, long positionMs) throws JSONException {
        JSONObject state = state();
        if (state == null) return emptySelection();
        JSONObject settings = state.optJSONObject("settings");
        if (settings != null && "web".equals(settings.optString("androidPlaybackEngine"))) return emptySelection();
        JSONArray playlists = state.optJSONArray("playlists");
        if (playlists == null) return emptySelection();
        Set<Uri> grants = grants();
        for (int i = 0; i < playlists.length(); i++) {
            JSONObject playlist = playlists.optJSONObject(i);
            if (playlist == null) continue;
            List<MediaItem> items = tracks(playlist, grants, true);
            for (int index = 0; index < items.size(); index++) {
                if (selectedId.equals(items.get(index).mediaId)) {
                    return new MediaItemsWithStartPosition(items, index, positionMs);
                }
            }
        }
        return emptySelection();
    }

    private static MediaItemsWithStartPosition emptySelection() {
        return new MediaItemsWithStartPosition(new ArrayList<>(), C.INDEX_UNSET, C.TIME_UNSET);
    }
}

package com.bmfreemusic.app;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Iterator;
import java.util.Locale;

/** SQLite library. The state row and all of its references are committed together. */
final class LibraryDatabase extends SQLiteOpenHelper {
    static final String NAME = "library.db";
    private static final int SCHEMA_VERSION = 1;
    private static final String[] LIBRARY_TABLES = {
            "playlist_items", "favorites", "history", "queue_entries", "playlists", "tracks", "lyric_offsets"
    };

    LibraryDatabase(Context context) {
        super(context.getApplicationContext(), NAME, null, SCHEMA_VERSION);
    }

    @Override public void onConfigure(SQLiteDatabase db) {
        db.setForeignKeyConstraintsEnabled(true);
    }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
        db.execSQL("CREATE TABLE legacy_snapshots (id TEXT PRIMARY KEY, payload TEXT NOT NULL)");
        db.execSQL("CREATE TABLE tracks (id TEXT PRIMARY KEY)");
        db.execSQL("CREATE TABLE playlists (id TEXT PRIMARY KEY, position INTEGER NOT NULL UNIQUE, payload TEXT NOT NULL)");
        db.execSQL("CREATE TABLE playlist_items (playlist_id TEXT NOT NULL REFERENCES playlists(id), "
                + "position INTEGER NOT NULL, track_id TEXT NOT NULL REFERENCES tracks(id), payload TEXT NOT NULL, "
                + "PRIMARY KEY (playlist_id, position))");
        db.execSQL("CREATE TABLE favorites (id TEXT PRIMARY KEY, position INTEGER NOT NULL UNIQUE, "
                + "track_id TEXT NOT NULL REFERENCES tracks(id), payload TEXT NOT NULL)");
        db.execSQL("CREATE TABLE history (position INTEGER PRIMARY KEY, played_at INTEGER NOT NULL, "
                + "track_id TEXT NOT NULL REFERENCES tracks(id), payload TEXT NOT NULL)");
        db.execSQL("CREATE INDEX history_by_time ON history(played_at)");
        db.execSQL("CREATE TABLE queue_entries (id TEXT PRIMARY KEY, position INTEGER NOT NULL UNIQUE, "
                + "track_id TEXT NOT NULL REFERENCES tracks(id), payload TEXT NOT NULL)");
        db.execSQL("CREATE TABLE lyric_offsets (id TEXT PRIMARY KEY, offset_ms INTEGER NOT NULL)");
        db.execSQL("CREATE TABLE player_snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL)");
        db.execSQL("CREATE TABLE sync_ops (op_id TEXT PRIMARY KEY, payload TEXT NOT NULL)");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        throw new IllegalStateException("No migration for library schema " + oldVersion + " to " + newVersion);
    }

    private static String meta(SQLiteDatabase db, String key) {
        try (Cursor rows = db.query("meta", new String[]{"value"}, "key = ?", new String[]{key}, null, null, null)) {
            return rows.moveToFirst() ? rows.getString(0) : null;
        }
    }

    private static void setMeta(SQLiteDatabase db, String key, String value) {
        ContentValues row = new ContentValues();
        row.put("key", key);
        row.put("value", value);
        db.insertWithOnConflict("meta", null, row, SQLiteDatabase.CONFLICT_REPLACE);
    }

    synchronized String read() throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransactionNonExclusive();
        try {
            JSONObject state = readState(db);
            JSONObject response = new JSONObject().put("state", state == null ? JSONObject.NULL : state);
            db.setTransactionSuccessful();
            return response.toString();
        } finally {
            db.endTransaction();
        }
    }

    synchronized boolean migrate(String stateJson, String copiesJson) throws JSONException {
        JSONObject state = new JSONObject(stateJson);
        JSONArray copies = new JSONArray(copiesJson);
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            if (meta(db, "state") != null) return false;
            for (int i = 0; i < copies.length(); i++) {
                JSONObject copy = copies.getJSONObject(i);
                ContentValues row = new ContentValues();
                row.put("id", copy.getString("id"));
                row.put("payload", withoutCredentials(copy).toString());
                db.insertOrThrow("legacy_snapshots", null, row);
            }
            writeState(db, state);
            if (!equivalent(state, readState(db))) throw new JSONException("Library migration validation failed");
            setMeta(db, "migration", "legacy-v1");
            db.setTransactionSuccessful();
            return true;
        } finally {
            db.endTransaction();
        }
    }

    synchronized boolean save(String stateJson, long baseRevision) throws JSONException {
        JSONObject state = new JSONObject(stateJson);
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            String previous = meta(db, "state");
            long revision = previous == null ? 0 : new JSONObject(previous).optLong("_savedAt");
            if (previous == null || revision != baseRevision || state.optLong("_savedAt") <= revision) return false;
            writeState(db, state);
            db.setTransactionSuccessful();
            return true;
        } finally {
            db.endTransaction();
        }
    }

    synchronized String protectionCopies() throws JSONException {
        JSONArray out = new JSONArray();
        try (Cursor rows = getReadableDatabase().rawQuery("SELECT payload FROM legacy_snapshots ORDER BY id", null)) {
            while (rows.moveToNext()) out.put(new JSONObject(rows.getString(0)));
        }
        return out.toString();
    }

    synchronized String readCheckpoint() {
        try (Cursor rows = getReadableDatabase().rawQuery("SELECT payload FROM player_snapshot WHERE id = 1", null)) {
            return rows.moveToFirst() ? rows.getString(0) : "";
        }
    }

    synchronized boolean saveCheckpoint(String payload) throws JSONException {
        if (!"null".equals(payload)) {
            JSONObject value = new JSONObject(payload);
            if (value.getString("entryId").isEmpty() || value.getDouble("positionMs") < 0) return false;
        }
        ContentValues row = new ContentValues();
        row.put("id", 1);
        row.put("payload", payload);
        return getWritableDatabase().insertWithOnConflict("player_snapshot", null, row, SQLiteDatabase.CONFLICT_REPLACE) >= 0;
    }

    private static JSONObject readState(SQLiteDatabase db) throws JSONException {
        String value = meta(db, "state");
        if (value == null) return null;
        JSONObject state = new JSONObject(value);
        JSONObject settings = state.getJSONObject("settings");
        JSONObject offsets = new JSONObject();
        try (Cursor rows = db.rawQuery("SELECT id, offset_ms FROM lyric_offsets", null)) {
            while (rows.moveToNext()) offsets.put(rows.getString(0), rows.getLong(1));
        }
        settings.put("lyricOffsets", offsets);
        JSONArray playlists = new JSONArray();
        try (Cursor rows = db.rawQuery("SELECT id, payload FROM playlists ORDER BY position", null)) {
            while (rows.moveToNext()) {
                JSONObject playlist = new JSONObject(rows.getString(1));
                playlist.put("tracks", readRows(db, "SELECT payload FROM playlist_items WHERE playlist_id = ? ORDER BY position",
                        new String[]{rows.getString(0)}, null));
                playlists.put(playlist);
            }
        }
        state.put("playlists", playlists);
        state.put("liked", readRows(db, "SELECT payload FROM favorites ORDER BY position", null, null));
        state.put("recent", readRows(db, "SELECT payload FROM history ORDER BY position", null, null));
        JSONArray queueIds = new JSONArray();
        state.put("queue", readRows(db, "SELECT payload, id FROM queue_entries ORDER BY position", null, queueIds));
        state.put("queueEntryIds", queueIds);
        JSONObject journal = state.optJSONObject("_sync");
        if (journal != null) journal.put("ops", readRows(db, "SELECT payload FROM sync_ops ORDER BY op_id", null, null));
        return state;
    }

    private static JSONArray readRows(SQLiteDatabase db, String query, String[] args, JSONArray ids) throws JSONException {
        JSONArray entries = new JSONArray();
        try (Cursor rows = db.rawQuery(query, args)) {
            while (rows.moveToNext()) {
                entries.put(new JSONObject(rows.getString(0)));
                if (ids != null) ids.put(rows.getString(1));
            }
        }
        return entries;
    }

    private static void writeState(SQLiteDatabase db, JSONObject input) throws JSONException {
        JSONObject metadata = new JSONObject(input.toString());
        for (String table : LIBRARY_TABLES) db.delete(table, null, null);
        JSONArray playlists = (JSONArray) metadata.remove("playlists");
        for (int i = 0; i < playlists.length(); i++) {
            JSONObject playlist = playlists.getJSONObject(i);
            String id = new JSONArray().put(playlist.get("id")).toString();
            JSONArray tracks = (JSONArray) playlist.remove("tracks");
            ContentValues row = new ContentValues();
            row.put("id", id);
            row.put("position", i);
            row.put("payload", playlist.toString());
            db.insertOrThrow("playlists", null, row);
            for (int j = 0; j < tracks.length(); j++) {
                ContentValues item = trackRow(db, tracks.getJSONObject(j), j);
                item.put("playlist_id", id);
                db.insertOrThrow("playlist_items", null, item);
            }
        }
        JSONArray ids = (JSONArray) metadata.remove("queueEntryIds");
        JSONArray queue = (JSONArray) metadata.remove("queue");
        int queueIndex = metadata.getInt("queueIndex");
        if (ids.length() != queue.length()
                || (queue.length() == 0 ? queueIndex != -1 : queueIndex < 0 || queueIndex >= queue.length())) {
            throw new JSONException("Invalid queue selection");
        }
        for (int i = 0; i < queue.length(); i++) {
            ContentValues item = trackRow(db, queue.getJSONObject(i), i);
            item.put("id", ids.getString(i));
            db.insertOrThrow("queue_entries", null, item);
        }
        JSONArray liked = (JSONArray) metadata.remove("liked");
        for (int i = 0; i < liked.length(); i++) {
            JSONObject track = liked.getJSONObject(i);
            ContentValues item = trackRow(db, track, i);
            item.put("id", track.optString("key", item.getAsString("track_id")));
            db.insertOrThrow("favorites", null, item);
        }
        JSONArray recent = (JSONArray) metadata.remove("recent");
        for (int i = 0; i < recent.length(); i++) {
            JSONObject track = recent.getJSONObject(i);
            ContentValues item = trackRow(db, track, i);
            item.put("played_at", track.optLong("playedAt", 0));
            db.insertOrThrow("history", null, item);
        }
        JSONObject offsets = (JSONObject) metadata.getJSONObject("settings").remove("lyricOffsets");
        if (offsets != null) {
            Iterator<String> keys = offsets.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                ContentValues row = new ContentValues();
                row.put("id", key);
                row.put("offset_ms", offsets.getLong(key));
                db.insertOrThrow("lyric_offsets", null, row);
            }
        }
        db.delete("sync_ops", null, null);
        JSONObject journal = metadata.optJSONObject("_sync");
        if (journal != null) {
            Object operations = journal.remove("ops");
            if (!(operations instanceof JSONArray)) throw new JSONException("Invalid sync journal");
            JSONArray ops = (JSONArray) operations;
            for (int i = 0; i < ops.length(); i++) {
                JSONObject operation = ops.getJSONObject(i);
                ContentValues row = new ContentValues();
                row.put("op_id", operation.getString("opId"));
                row.put("payload", operation.toString());
                db.insertOrThrow("sync_ops", null, row);
            }
        }
        setMeta(db, "state", metadata.toString());
    }

    private static ContentValues trackRow(SQLiteDatabase db, JSONObject track, int position) {
        String id = new JSONArray().put(track.optString("source")).put(track.optString("id", track.optString("key")))
                .put(track.optString("variant")).toString();
        ContentValues reference = new ContentValues();
        reference.put("id", id);
        db.insertWithOnConflict("tracks", null, reference, SQLiteDatabase.CONFLICT_IGNORE);
        ContentValues row = new ContentValues();
        row.put("track_id", id);
        row.put("position", position);
        row.put("payload", track.toString());
        return row;
    }

    static Object withoutCredentials(Object in) throws JSONException {
        if (in instanceof JSONObject) {
            JSONObject original = (JSONObject) in;
            JSONObject clean = new JSONObject();
            Iterator<String> keys = original.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                if (!key.toLowerCase(Locale.ROOT).matches(
                        "accounts?|cookies?|auth(orization)?|password|credentials|secret|(?:access|refresh)?token|pairing|preresolved|bloburl|downloadtasks|_sync")) {
                    clean.put(key, withoutCredentials(original.get(key)));
                }
            }
            return clean;
        }
        if (in instanceof JSONArray) {
            JSONArray array = (JSONArray) in;
            JSONArray clean = new JSONArray();
            for (int i = 0; i < array.length(); i++) clean.put(withoutCredentials(array.get(i)));
            return clean;
        }
        return in;
    }

    private static boolean equivalent(Object a, Object b) throws JSONException {
        if (a instanceof JSONObject && b instanceof JSONObject) {
            JSONObject left = (JSONObject) a;
            JSONObject right = (JSONObject) b;
            if (left.length() != right.length()) return false;
            Iterator<String> keys = left.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                if (!right.has(key) || !equivalent(left.get(key), right.get(key))) return false;
            }
            return true;
        }
        if (a instanceof JSONArray && b instanceof JSONArray) {
            JSONArray left = (JSONArray) a;
            JSONArray right = (JSONArray) b;
            if (left.length() != right.length()) return false;
            for (int i = 0; i < left.length(); i++) if (!equivalent(left.get(i), right.get(i))) return false;
            return true;
        }
        return a instanceof Number && b instanceof Number
                ? ((Number) a).doubleValue() == ((Number) b).doubleValue() : a.equals(b);
    }
}

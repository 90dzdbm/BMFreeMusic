// ============================================================================
// Models.cs — 数据模型（对齐 src/js/core/store.js 的结构）
// ============================================================================
using System;
using System.Collections.Generic;
using Newtonsoft.Json;

namespace BMFreeMusic
{
    /// <summary>统一曲目模型，对应前端 Track 对象</summary>
    public sealed class Track
    {
        [JsonProperty("key")] public string Key { get; set; }
        [JsonProperty("id")] public string Id { get; set; }
        [JsonProperty("source")] public string Source { get; set; }
        [JsonProperty("name")] public string Name { get; set; }
        [JsonProperty("artist")] public string Artist { get; set; }
        [JsonProperty("album")] public string Album { get; set; }
        [JsonProperty("duration")] public long Duration { get; set; }   // 毫秒
        [JsonProperty("cover")] public string Cover { get; set; }
        [JsonProperty("extra")] public Dictionary<string, string> Extra { get; set; }

        [JsonIgnore] public long LikedAt { get; set; }

        public Track()
        {
            Extra = new Dictionary<string, string>();
        }

        public static Track Make(string source, string id, string name, string artist,
                                 string album, long duration, string cover)
        {
            Track t = new Track();
            t.Key = source + ":" + id;
            t.Id = id ?? "";
            t.Source = source;
            t.Name = string.IsNullOrEmpty(name) ? "未知曲目" : name;
            t.Artist = string.IsNullOrEmpty(artist) ? "未知歌手" : artist;
            t.Album = album ?? "";
            t.Duration = duration;
            t.Cover = cover ?? "";
            return t;
        }

        public string ExtraGet(string k)
        {
            string v;
            if (Extra != null && Extra.TryGetValue(k, out v)) return v;
            return "";
        }

        public void ExtraSet(string k, string v)
        {
            if (Extra == null) Extra = new Dictionary<string, string>();
            Extra[k] = v;
        }

        public string KeyOf()
        {
            return (Source ?? "") + ":" + (Id ?? "");
        }

        public Track Clone()
        {
            Track t = new Track();
            t.Key = Key; t.Id = Id; t.Source = Source; t.Name = Name;
            t.Artist = Artist; t.Album = Album; t.Duration = Duration; t.Cover = Cover;
            t.LikedAt = LikedAt;
            if (Extra != null)
                foreach (var kv in Extra) t.Extra[kv.Key] = kv.Value;
            return t;
        }
    }

    /// <summary>本地歌单</summary>
    public sealed class Playlist
    {
        [JsonProperty("id")] public string Id { get; set; }
        [JsonProperty("name")] public string Name { get; set; }
        [JsonProperty("desc")] public string Desc { get; set; }
        [JsonProperty("cover")] public string Cover { get; set; }
        [JsonProperty("createdAt")] public long CreatedAt { get; set; }
        [JsonProperty("tracks")] public List<Track> Tracks { get; set; }

        public Playlist() { Tracks = new List<Track>(); }
    }

    /// <summary>平台账号绑定</summary>
    public sealed class Account
    {
        [JsonProperty("cookie")] public string Cookie { get; set; }
        [JsonProperty("nickname")] public string Nickname { get; set; }
        [JsonProperty("updatedAt")] public long UpdatedAt { get; set; }
    }

    /// <summary>歌词行</summary>
    public struct LyricLine
    {
        public long Time;
        public string Text;
    }

    /// <summary>歌词集合</summary>
    public sealed class Lyrics
    {
        public string Raw = "";
        public string Tlyric = "";
        public List<LyricLine> Lines = new List<LyricLine>();

        public string CurrentLine(long posMs)
        {
            string best = "";
            for (int i = 0; i < Lines.Count; i++)
            {
                if (Lines[i].Time <= posMs) best = Lines[i].Text;
                else break;
            }
            return best;
        }
    }

    /// <summary>歌单详情（远端）</summary>
    public sealed class RemotePlaylist
    {
        public string Id = "";
        public string Source = "";
        public string Name = "";
        public string Desc = "";
        public string Cover = "";
        public string Creator = "";
        public int TrackCount;
        public List<Track> Tracks = new List<Track>();
    }

    /// <summary>解析出来的播放地址</summary>
    public sealed class Resolved
    {
        public string Url = "";
        public string RawUrl = "";
        public string Cover = "";
        public long Duration;
        public string FallbackFrom;
        public Track Matched;
        public bool IsLocal;
    }
}

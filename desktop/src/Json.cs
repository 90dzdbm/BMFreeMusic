// ============================================================================
// Json.cs — 极简 JSON 工具（移植自 Android 版 Json.java）
// ============================================================================
using System;
using System.Collections.Generic;
using System.Text;

namespace BMFreeMusic
{
    internal static class Json
    {
        /// <summary>解析顶层扁平对象，标量值转成字符串；嵌套结构直接跳过</summary>
        public static Dictionary<string, string> ParseObject(string src)
        {
            if (src == null) return null;
            var result = new Dictionary<string, string>();
            int pos = 0, n = src.Length;

            SkipWs(src, ref pos);
            if (pos >= n || src[pos] != '{') return null;
            pos++;

            while (pos < n)
            {
                SkipWs(src, ref pos);
                if (pos >= n) break;
                char c = src[pos];
                if (c == '}') { pos++; break; }
                if (c == ',') { pos++; continue; }
                if (c != '"') { pos++; continue; }

                string key = ReadString(src, ref pos);
                SkipWs(src, ref pos);
                if (pos < n && src[pos] == ':') pos++;
                SkipWs(src, ref pos);
                if (pos >= n) break;

                char v = src[pos];
                if (v == '"')
                {
                    result[key] = ReadString(src, ref pos);
                }
                else if (v == '{' || v == '[')
                {
                    SkipComposite(src, ref pos);
                }
                else
                {
                    int start = pos;
                    while (pos < n && src[pos] != ',' && src[pos] != '}') pos++;
                    string raw = src.Substring(start, pos - start).Trim();
                    if (raw.Length > 0 && raw != "null") result[key] = raw;
                }
            }
            return result;
        }

        private static void SkipWs(string s, ref int pos)
        {
            while (pos < s.Length && char.IsWhiteSpace(s[pos])) pos++;
        }

        private static string ReadString(string s, ref int pos)
        {
            var sb = new StringBuilder();
            pos++; // skip opening quote
            while (pos < s.Length)
            {
                char c = s[pos++];
                if (c == '"') break;
                if (c == '\\' && pos < s.Length)
                {
                    char e = s[pos++];
                    switch (e)
                    {
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'u':
                            if (pos + 4 <= s.Length)
                            {
                                try
                                {
                                    sb.Append((char)Convert.ToInt32(s.Substring(pos, 4), 16));
                                    pos += 4;
                                }
                                catch { }
                            }
                            break;
                        default: sb.Append(e); break;
                    }
                }
                else sb.Append(c);
            }
            return sb.ToString();
        }

        private static void SkipComposite(string s, ref int pos)
        {
            char open = s[pos];
            char close = open == '{' ? '}' : ']';
            int depth = 0;
            bool inStr = false;
            while (pos < s.Length)
            {
                char c = s[pos++];
                if (inStr)
                {
                    if (c == '\\') pos++;
                    else if (c == '"') inStr = false;
                    continue;
                }
                if (c == '"') inStr = true;
                else if (c == open) depth++;
                else if (c == close)
                {
                    depth--;
                    if (depth == 0) return;
                }
            }
        }

        public static string Esc(string s)
        {
            if (s == null) return "";
            var sb = new StringBuilder(s.Length + 16);
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    default:
                        if (c < 0x20) sb.AppendFormat("\\u{0:x4}", (int)c);
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }
    }
}

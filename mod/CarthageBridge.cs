// CarthageBridge: lets a program on this PC command the enemy army.
//   GET  http://127.0.0.1:8642/state   -> JSON battlefield
//   GET  http://127.0.0.1:8642/terrain -> JSON, the ground of the whole map (fixed during a battle)
//   POST http://127.0.0.1:8642/orders  -> one order per line (see Execute)
//   GET  http://127.0.0.1:8642/replay  -> JSON, both armies through the whole battle. Refused until the battle is over.
// Every request must carry the header "X-Carthage: 1" so web pages cannot call it.
// If no orders request arrives for ReleaseAfter seconds, the game's own AI resumes.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using BepInEx;
using BepInEx.Logging;
using BepInEx.Unity.IL2CPP;
using HarmonyLib;
using UnityEngine;
using UnityEngine.EventSystems;
using UnitList = Il2CppSystem.Collections.Generic.List<UnitMovement>;

namespace CarthageBridge
{
    [BepInPlugin("local.carthage.bridge", "Carthage Bridge", "1.4.0")]
    public class Plugin : BasePlugin
    {
        internal static ManualLogSource L;
        public override void Load()
        {
            L = Log;
            new Harmony("local.carthage.bridge").PatchAll(typeof(Patches));
            // Result reporting is optional: if a game update renames these, commanding still works.
            try { new Harmony("local.carthage.bridge.results").PatchAll(typeof(ResultPatches)); }
            catch (Exception e) { L.LogWarning("battle results unavailable: " + e.Message); }
            try { new Harmony("local.carthage.bridge.deploy").PatchAll(typeof(DeployPatches)); }
            catch (Exception e) { L.LogWarning("deployment by the commander unavailable: " + e.Message); }
            try { Banner.It = AddComponent<Banner>(); Banner.It.enabled = false; }
            catch (Exception e) { L.LogWarning("on-screen messages unavailable: " + e.Message); }
            // Without the key patches, typing would press the game's own shortcuts, so then there is no answering either.
            try { new Harmony("local.carthage.bridge.keys").PatchAll(typeof(KeyPatches)); AddComponent<Chat>(); Chat.On = Banner.It != null; }
            catch (Exception e) { L.LogWarning("answering the commander unavailable: " + e.Message); }
            Bridge.StartServer();
            L.LogInfo("Bridge listening on http://127.0.0.1:8642/");
        }
    }

    internal static class Patches
    {
        [HarmonyPatch(typeof(BattleManager), "Update"), HarmonyPostfix]
        static void Tick() { Bridge.MainThreadTick(); }

        // While externally commanded, hold the army-level AI loop at its current step.
        [HarmonyPatch(typeof(BattleAI._AI_Awareness_FieldBattle_Normal_d__63), "MoveNext"), HarmonyPrefix]
        static bool HoldAI(BattleAI._AI_Awareness_FieldBattle_Normal_d__63 __instance, ref bool __result)
        {
            try
            {
                Bridge.AiTicks++;
                var ai = __instance.__4__this;
                if (ai == null || !Bridge.Controls(ai.myTeam)) return true;
                Bridge.AiHeld++;
                __result = true;
                return false;
            }
            catch (Exception e) { Plugin.L.LogError(e); return true; }
        }
    }

    internal static class ResultPatches
    {
        [HarmonyPatch(typeof(BattleAndDeploy), "EndBattle"), HarmonyPrefix]
        static void End(int victoriousTeam) { Bridge.OnEnd(victoriousTeam); }
        [HarmonyPatch(typeof(BattleAndDeploy), "ClickOn_EndBattleManually"), HarmonyPrefix]
        static void Manual() { Bridge.Manual = true; }
        [HarmonyPatch(typeof(UnitsListBattle), "WhenHQdeath"), HarmonyPrefix]
        static void HqDeath(int whatTeam) { Bridge.OnHq(whatTeam, "general killed"); }
        [HarmonyPatch(typeof(UnitsListBattle), "WhenHQretreat"), HarmonyPrefix]
        static void HqRetreat(int whatTeam) { Bridge.OnHq(whatTeam, "general fled"); }
    }

    internal static class DeployPatches
    {
        // From here on both armies stand on the field and the human may arrange theirs.
        [HarmonyPatch(typeof(BattleAndDeploy), "AfterCampDeploy_ShowUnits"), HarmonyPostfix]
        static void Shown(BattleAndDeploy __instance) { Bridge.DeployOpen = __instance.Pointer; }
    }

    // While the human types an answer the game must not see the keys: nearly every letter is one of its shortcuts.
    // Only the KeyCode versions: GetKeyInt and its like are the same machine code, and must not be patched twice.
    internal static class KeyPatches
    {
        [HarmonyPatch(typeof(Input), "GetKey", typeof(KeyCode)), HarmonyPrefix]
        static bool Held(ref bool __result) { if (!Chat.Blocks) return true; __result = false; return false; }
        [HarmonyPatch(typeof(Input), "GetKeyDown", typeof(KeyCode)), HarmonyPrefix]
        static bool Down(ref bool __result) { if (!Chat.Blocks) return true; __result = false; return false; }
        [HarmonyPatch(typeof(Input), "GetKeyUp", typeof(KeyCode)), HarmonyPrefix]
        static bool Up(ref bool __result) { if (!Chat.Blocks) return true; __result = false; return false; }
        [HarmonyPatch(typeof(Input), "get_inputString"), HarmonyPrefix]
        static bool Text(ref string __result) { if (!Chat.Blocks) return true; __result = ""; return false; }
    }

    // The human's side of the conversation: T opens a line, Enter sends it, Escape closes it. Works in any phase of a battle,
    // paused too, but only while a commander is connected.
    public class Chat : MonoBehaviour
    {
        public Chat(IntPtr p) : base(p) { }
        internal const int Longest = 160;
        const KeyCode Key = KeyCode.T; // one of the few letters the game does not use
        internal static bool On, Open;
        internal static string Typed = "", Sent; internal static float SentUntil;
        static bool reading, released, navOff; static float blockUntil;
        // Also for a moment after closing, so that the game does not see the Enter or Escape that closed it.
        internal static bool Blocks { get { return !reading && (Open || Time.realtimeSinceStartup < blockUntil); } }
        internal static bool Ready { get { return On && Bridge.InBattle && Bridge.InContact; } }

        void Update()
        {
            if (!On) return;
            try { reading = true; Work(); }
            catch (Exception e) { Plugin.L.LogError(e); On = false; Close(); }
            finally { reading = false; }
        }
        static void Work()
        {
            if (!Open)
            {
                if (Time.realtimeSinceStartup < blockUntil) return;
                if (navOff) Navigation(true);
                if (Input.GetKeyDown(Key) && Ready) { Open = true; released = false; Typed = ""; Navigation(false); Banner.It.enabled = true; }
                return;
            }
            if (!Bridge.InBattle || Input.GetKeyDown(KeyCode.Escape)) { Close(); return; }
            if (!released && !Input.GetKey(Key)) released = true;
            bool send = Input.GetKeyDown(KeyCode.Return) || Input.GetKeyDown(KeyCode.KeypadEnter);
            foreach (char c in Input.inputString ?? "")
            {
                if (c == '\n' || c == '\r') { send = true; break; }
                if (c == '\b') { if (Typed.Length > 0) Typed = Typed.Substring(0, Typed.Length - 1); }
                else if (!released && (c == 't' || c == 'T')) continue; // the key that opened the line, still held down
                else if (c >= ' ' && c != 127 && Typed.Length < Longest) Typed += c;
            }
            if (!send) return;
            string text = Typed.Trim();
            if (text.Length > 0) { Bridge.Hear(text); Sent = text; SentUntil = Time.realtimeSinceStartup + 4f; }
            Close();
        }
        static void Close() { Open = false; blockUntil = Time.realtimeSinceStartup + 0.25f; }
        // Otherwise Enter would also press whichever button was clicked last.
        static void Navigation(bool on) { navOff = !on; var es = EventSystem.current; if (es != null) es.sendNavigationEvents = on; }
    }

    // Lines of text at the top of the screen: what the opposing general has to say, and the human's answer.
    public class Banner : MonoBehaviour
    {
        public Banner(IntPtr p) : base(p) { }
        internal static Banner It;
        static string text; static float until; static GUIStyle style, small;
        internal static bool Show(string t)
        {
            if (It == null) return false;
            text = t.Length > 160 ? t.Substring(0, 160) : t; until = Time.realtimeSinceStartup + 5f + text.Length * 0.05f; It.enabled = true;
            return true;
        }
        void OnGUI()
        {
            float now = Time.realtimeSinceStartup;
            if (text != null && now > until) text = null;
            if (Chat.Sent != null && now > Chat.SentUntil) Chat.Sent = null;
            if (text == null && Chat.Sent == null && !Chat.Open) { enabled = false; return; }
            try
            {
                if (style == null)
                {
                    style = new GUIStyle { alignment = TextAnchor.MiddleCenter, wordWrap = true, richText = false };
                    small = new GUIStyle { alignment = TextAnchor.LowerRight, richText = false };
                    small.normal.textColor = new Color(0.8f, 0.8f, 0.8f);
                }
                style.fontSize = Math.Max(16, Screen.height / 42); small.fontSize = Math.Max(11, Screen.height / 72);
                float y = Screen.height * 0.12f;
                if (text != null) Box(y, text, new Color(1f, 0.93f, 0.78f), Chat.Ready && !Chat.Open ? "T: answer" : null);
                y += Screen.height * 0.095f; // the human's line keeps its place, whether or not the general is speaking
                if (Chat.Open) Box(y, "You: " + Chat.Typed + "_", Color.white, Chat.Typed.Length + "/" + Chat.Longest + "   Enter: send   Esc: close");
                else if (Chat.Sent != null) Box(y, "You: " + Chat.Sent, new Color(0.75f, 0.87f, 1f), "sent");
            }
            catch (Exception e) { Plugin.L.LogWarning("banner: " + e.Message); text = null; Chat.Sent = null; Chat.On = Chat.Open = false; enabled = false; }
        }
        static void Box(float y, string line, Color ink, string note)
        {
            float w = Screen.width * 0.5f, h = Screen.height * 0.09f, x = (Screen.width - w) / 2;
            GUI.color = new Color(0f, 0f, 0f, 0.72f); GUI.DrawTexture(new Rect(x, y, w, h), Texture2D.whiteTexture);
            GUI.color = Color.white; style.normal.textColor = ink;
            GUI.Label(new Rect(x + 16, y, w - 32, h), line, style);
            if (note != null) GUI.Label(new Rect(x + 16, y, w - 24, h - 3), note, small);
        }
    }

    // Keeps both armies' movements for a replay. The commander can only read it once the battle is over (see Serve).
    internal static class Recorder
    {
        const float Every = 2f;
        static readonly object gate = new object();
        static StringBuilder frames, orders, units, talk; static string head, id, ground;
        static readonly Dictionary<int, string> last = new Dictionary<int, string>();
        static readonly Dictionary<int, float> told = new Dictionary<int, float>();
        static string finished; static float next; static DateTime tick; static bool open;

        internal static void Begin(string battleId)
        {
            lock (gate)
            {
                Close(null, null);
                id = battleId; frames = new StringBuilder(); orders = new StringBuilder(); units = new StringBuilder(); talk = new StringBuilder();
                head = ground = null; last.Clear(); told.Clear(); next = 0; open = true; tick = DateTime.UtcNow;
            }
        }
        internal static void Said(string text)
        {
            lock (gate) if (open) talk.Append(talk.Length > 0 ? "," : "").Append('[').Append(R(Time.time * 10)).Append(',').Append(Bridge.Q(text)).Append(']');
        }
        internal static void Tick(int foe, string phase)
        {
            tick = DateTime.UtcNow;
            if (!open || foe < 0 || Time.time < next || phase == "deployment") return;
            next = Time.time + (phase == "camp_march" ? 3 * Every : Every);
            lock (gate) Frame(foe, phase);
        }
        static int R(float f) { return float.IsNaN(f) || float.IsInfinity(f) ? 0 : (int)Math.Round(f); }
        static void Frame(int foe, string phase)
        {
            if (head == null)
            {
                string a = "", b = "";
                try { a = Ref.battleManager._armiesFactions[0].ToString(); b = Ref.battleManager._armiesFactions[1].ToString(); } catch { }
                head = "\"ai\":" + foe + ",\"factions\":[" + Bridge.Q(a) + "," + Bridge.Q(b) + "]";
            }
            if (ground == null) { var g = Bridge.Ground(); if (!g.Contains("\"id\":null")) ground = g; }
            var f = new StringBuilder(); int t10 = R(Time.time * 10);
            var all = UnitsListBattle._units; var ids = new Dictionary<IntPtr, int>();
            for (int t = 0; t < 2; t++) for (int i = 0; i < all[t].Length; i++) if (all[t][i] != null) ids[all[t][i].Pointer] = t * 1000 + i;
            for (int t = 0; t < 2; t++) for (int i = 0; i < all[t].Length; i++)
            {
                var u = all[t][i]; int k = t * 1000 + i; string was; bool known = last.TryGetValue(k, out was);
                if (u == null || !Bridge.Alive(u)) { if (known && was != "") { f.Append(',').Append(k).Append(",0,0,0,0,0,16"); last[k] = ""; } continue; }
                if (!known) units.Append(units.Length > 0 ? "," : "").Append('[').Append(k).Append(',').Append(u.myGeneralIndex.y).Append(',').Append(Bridge.Q(Bridge.TypeOf(u))).Append(',').Append(R(u.stat_maxSoldiers)).Append(']');
                int flags = (u.inCombat ? 1 : 0) | (u.startedRetreat ? 2 : 0) | (u.isHidden ? 4 : 0) | (u.isMoving ? 8 : 0);
                float rot = u.myTransform != null ? u.myTransform.eulerAngles.z : 0;
                string now = R(u.myPos.x * 20) + "," + R(u.myPos.y * 20) + "," + R(rot / 10) + "," + R(u.stat_soldiers) + "," + R(u.stamina / 5) * 5 + "," + flags;
                if (now != was) { f.Append(',').Append(k).Append(',').Append(now); last[k] = now; }
                float o = u.time_lastReceivedOrder, before;
                if (told.TryGetValue(k, out before) && before != o && phase == "active")
                {
                    int target = -1; if (u.targetedEnemy != null && !ids.TryGetValue(u.targetedEnemy.Pointer, out target)) target = -1;
                    orders.Append(orders.Length > 0 ? "," : "").Append('[').Append(R(o * 10)).Append(',').Append(k).Append(',').Append(R(u.pos_ordered.x * 20)).Append(',').Append(R(u.pos_ordered.y * 20)).Append(',').Append(target).Append(']');
                }
                told[k] = o;
            }
            frames.Append(frames.Length > 0 ? ",[" : "[").Append(t10).Append(',').Append(phase == "camp_march" ? 0 : 1).Append(f).Append(']');
        }
        internal static void End(int foe, string winner, string reason)
        {
            lock (gate) { if (!open) return; try { Frame(foe, "active"); } catch { } Close(winner, reason); }
        }
        static void Close(string winner, string reason)
        {
            if (!open) return; open = false;
            if (head != null) finished = "{\"id\":" + Bridge.Q(id) + "," + head + ",\"winner\":" + Bridge.Q(winner) + ",\"reason\":" + Bridge.Q(reason) + ",\"units\":[" + units + "],\"talk\":[" + talk + "],\"orders\":[" + orders + "],\"frames\":[" + frames + "],\"ground\":" + (ground ?? "null") + "}";
            frames = orders = units = talk = null;
        }
        // Called from the web thread. A battle that was left without a result counts as over once its scene has been gone for 20 s.
        internal static string Read()
        {
            lock (gate)
            {
                if (open && head != null && (DateTime.UtcNow - tick).TotalSeconds > 20) Close(null, "left before the end");
                if (open && head != null) return "{\"error\":\"the battle is not over yet\"}";
                return finished ?? "{\"error\":\"no finished battle since the game was started\"}";
            }
        }
    }

    // What the commander last saw of an opposing unit. Never updated while the unit is hidden.
    internal class Seen
    {
        public float x, y, soldiers, time;
        public string type, cls;
        public bool routing, lost;
        public int legion;
    }
    internal class Step { public float x, y, moved; }

    internal class Job
    {
        public string Orders; // null = state request
        public bool Terrain;
        public string Reply;
        public ManualResetEventSlim Done = new ManualResetEventSlim(false);
    }

    internal static class Bridge
    {
        const float ReleaseAfter = 10f;
        internal static int AiTicks, AiHeld;
        static int team = -1;
        static float lastContact = -999f;
        static readonly ConcurrentQueue<Job> jobs = new ConcurrentQueue<Job>();
        static readonly CultureInfo C = CultureInfo.InvariantCulture;

        // What the human answered in this battle. The commander gets the last 20 with every state and remembers which ones it has read.
        static readonly List<string> heard = new List<string>(); static int heardNo; static long lastRequest;
        internal static bool InBattle { get { return battle != IntPtr.Zero && Ref.battleAndDeploy != null; } }
        internal static bool InContact { get { return (DateTime.UtcNow.Ticks - Interlocked.Read(ref lastRequest)) / TimeSpan.TicksPerSecond < 12; } }
        internal static void Hear(string text)
        {
            heard.Add("{\"n\":" + ++heardNo + ",\"t\":" + N(Time.time) + ",\"text\":" + Q(text) + "}");
            if (heard.Count > 20) heard.RemoveAt(0);
            Recorder.Said(text);
        }

        internal static bool Controls(int t)
        {
            return t == team && Time.realtimeSinceStartup - lastContact < ReleaseAfter;
        }

        internal static void StartServer()
        {
            var h = new HttpListener();
            h.Prefixes.Add("http://127.0.0.1:8642/");
            h.Start();
            var t = new Thread(() =>
            {
                while (true)
                {
                    HttpListenerContext c;
                    try { c = h.GetContext(); } catch { return; }
                    try { Serve(c); } catch (Exception e) { Plugin.L.LogWarning("request failed: " + e.Message); }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        static void Serve(HttpListenerContext c)
        {
            var job = new Job();
            string reply; int code = 200;
            if (c.Request.Headers["X-Carthage"] != "1") { code = 403; reply = "{\"error\":\"missing header\"}"; }
            else
            {
                Interlocked.Exchange(ref lastRequest, DateTime.UtcNow.Ticks);
                if (c.Request.HttpMethod == "POST")
                    using (var r = new StreamReader(c.Request.InputStream, Encoding.UTF8)) job.Orders = r.ReadToEnd();
                if (c.Request.HttpMethod == "GET" && c.Request.Url.AbsolutePath == "/replay") { Reply(c, 200, Recorder.Read()); return; }
                job.Terrain = c.Request.HttpMethod == "GET" && c.Request.Url.AbsolutePath == "/terrain";
                jobs.Enqueue(job);
                // The queue is only drained while a battle scene is running.
                if (job.Done.Wait(1500)) reply = job.Reply;
                else { job.Orders = ""; reply = "{\"battle\":false}"; }
            }
            Reply(c, code, reply);
        }
        static void Reply(HttpListenerContext c, int code, string reply)
        {
            var b = Encoding.UTF8.GetBytes(reply);
            c.Response.StatusCode = code;
            c.Response.ContentType = "application/json";
            c.Response.ContentLength64 = b.Length;
            c.Response.OutputStream.Write(b, 0, b.Length);
            c.Response.Close();
        }

        static IntPtr battle;
        internal static IntPtr DeployOpen;
        static int battleNo, lastFoe = -1; static float overAt = -1f;
        static string BattleId { get { return session + "-" + battleNo; } }
        static float startedAt = -1f, marchFrom = -1f, nextSample;
        static int winner = -1;
        static bool ended;
        internal static bool Manual;
        static string endReason;
        static readonly string[] hqFate = new string[2];
        static readonly Dictionary<int, Seen> seen = new Dictionary<int, Seen>();
        static readonly Dictionary<int, Step> steps = new Dictionary<int, Step>();
        static readonly HashSet<int> setOut = new HashSet<int>(); // units that have begun the camp march; the flag is only set as each one leaves

        internal static void OnHq(int t, string what) { if (t >= 0 && t < 2) hqFate[t] = what; }
        internal static void OnEnd(int victor)
        {
            if (ended) return;
            ended = true; winner = victor;
            if (Manual) { endReason = "ended by the player"; return; }
            if (victor < 0 || victor > 1) return;
            int standing = 0;
            try { foreach (var u in UnitsListBattle._units[1 - victor]) if (Alive(u) && !u.startedRetreat) standing++; } catch { standing = -1; }
            endReason = standing == 0 ? "army routed" : hqFate[1 - victor];
        }

        static void Sample()
        {
            var bd = Ref.battleAndDeploy;
            var p = bd == null ? IntPtr.Zero : bd.Pointer;
            if (p != battle)
            {
                battle = p; startedAt = marchFrom = -1f; winner = -1; ended = Manual = false; endReason = null;
                hqFate[0] = hqFate[1] = null; seen.Clear(); freed.Clear(); steps.Clear(); setOut.Clear(); heard.Clear(); heardNo = 0; lastContact = -999f;
                if (p != IntPtr.Zero) { battleNo++; overAt = -1f; lastFoe = -1; Recorder.Begin(BattleId); }
            }
            int foe = EnemyTeamOfPlayer();
            // Give the game a moment to name the winner before the recording is closed.
            if (foe >= 0) lastFoe = foe;
            if (UnitsListBattle.isBattleFinished || ended)
            {
                if (overAt < 0) overAt = Time.realtimeSinceStartup;
                if (lastFoe >= 0 && (ended || Time.realtimeSinceStartup - overAt > 5f)) Recorder.End(lastFoe, winner < 0 ? null : winner == lastFoe ? "ai" : "human", endReason);
            }
            if (foe < 0) return;
            if (startedAt >= 0) See(foe); // nothing is known of the other army while both are being deployed
            if (startedAt < 0 && Started(bd)) { startedAt = Time.realtimeSinceStartup; DeployOpen = IntPtr.Zero; }
            string now = Phase(foe);
            if (now != "finished") Recorder.Tick(foe, now);
            if (startedAt < 0 || !Marching(foe)) return;
            if (marchFrom < 0) marchFrom = Time.time;
            var mine = UnitsListBattle._units[foe];
            for (int i = 0; i < mine.Length; i++)
            {
                var u = mine[i];
                if (!Alive(u) || !u.isCampMarch) { steps.Remove(i); continue; }
                setOut.Add(i);
                Step s;
                if (!steps.TryGetValue(i, out s)) steps[i] = s = new Step { x = u.myPos.x, y = u.myPos.y, moved = Time.time };
                if (Math.Abs(u.myPos.x - s.x) + Math.Abs(u.myPos.y - s.y) > 0.3f) { s.x = u.myPos.x; s.y = u.myPos.y; s.moved = Time.time; }
            }
        }

        static void See(int foe)
        {
            var them = UnitsListBattle._units[1 - foe];
            for (int i = 0; i < them.Length; i++)
            {
                var u = them[i]; Seen s; seen.TryGetValue(i, out s);
                if (!Alive(u)) { if (s != null && !s.lost) seen.Remove(i); continue; }
                if (u.isHidden) { if (s != null) s.lost = true; continue; }
                if (s == null) seen[i] = s = new Seen();
                s.lost = false; s.x = u.myPos.x; s.y = u.myPos.y; s.soldiers = u.stat_soldiers; s.time = Time.time;
                s.type = TypeOf(u); s.cls = ClassOf(u); s.routing = u.startedRetreat; s.legion = u.myGeneralIndex.y;
            }
        }

        internal static string TypeOf(UnitMovement u) { return u.unitType == null ? "" : u.unitType.unitType.ToString(); }
        static string ClassOf(UnitMovement u) { return u.isCav ? "cav" : u.isSk ? "skirm" : "inf"; }

        static bool Started(BattleAndDeploy bd)
        {
            if (bd == null || bd.battleStarted) return true;
            foreach (var side in UnitsListBattle._units)
                if (side != null) foreach (var u in side) if (Alive(u) && (u.inCombat || u.isCampMarch)) return true;
            return false;
        }

        // deployment -> camp_march -> active -> finished. Orders only work while active.
        static string Phase(int foe)
        {
            if (UnitsListBattle.isBattleFinished || ended) return "finished";
            if (foe < 0 || startedAt < 0) return "deployment";
            if (Marching(foe) || Time.realtimeSinceStartup - startedAt < 3f) return "camp_march";
            return "active";
        }
        static string Blocked(string phase)
        {
            return phase == "active" ? null : phase == "deployment" ? "the armies are still being deployed"
                : phase == "camp_march" ? "still marching out of camp" : "the battle is over";
        }

        // Measured over about 2 seconds: real game speed, frame rate, and this mod's own share of each frame.
        static float mReal = -1f, mGame, realSpeed, fps, modMs; static int mFrame;
        static readonly System.Diagnostics.Stopwatch cost = new System.Diagnostics.Stopwatch();
        static void Measure()
        {
            float r = Time.realtimeSinceStartup;
            if (mReal >= 0 && r - mReal < 2f) return;
            int frames = Time.frameCount - mFrame;
            if (mReal >= 0 && frames > 0) { realSpeed = (Time.time - mGame) / (r - mReal); fps = frames / (r - mReal); modMs = (float)cost.Elapsed.TotalMilliseconds / frames; }
            mReal = r; mGame = Time.time; mFrame = Time.frameCount; cost.Reset();
        }

        internal static void MainThreadTick()
        {
            Measure();
            cost.Start();
            try { Work(); } finally { cost.Stop(); }
        }
        static void Work()
        {
            if (Time.realtimeSinceStartup >= nextSample)
            {
                nextSample = Time.realtimeSinceStartup + 0.5f;
                try { Sample(); } catch (Exception e) { Plugin.L.LogError(e); }
            }
            Job j;
            while (jobs.TryDequeue(out j))
            {
                try { j.Reply = j.Terrain ? Ground() : j.Orders == null ? State() : Execute(j.Orders); }
                catch (Exception e) { Plugin.L.LogError(e); j.Reply = "{\"error\":" + Q(e.Message) + "}"; }
                j.Done.Set();
            }
        }

        internal static string Q(string s)
        {
            if (s == null) return "null";
            var b = new StringBuilder("\"");
            foreach (var ch in s)
            {
                if (ch == '"' || ch == '\\') b.Append('\\').Append(ch);
                else if (ch < 32) b.Append(' ');
                else b.Append(ch);
            }
            return b.Append('"').ToString();
        }
        static string N(float f) { return float.IsNaN(f) || float.IsInfinity(f) ? "0" : f.ToString("0.###", C); }
        static string B(bool b) { return b ? "true" : "false"; }

        internal static bool Alive(UnitMovement u) { return u != null && !u.isDead && u.stat_soldiers > 0; }

        static int EnemyTeamOfPlayer()
        {
            var all = UnitsListBattle._units;
            if (all == null) return -1;
            for (int t = 0; t < all.Length; t++)
            {
                if (all[t] == null) continue;
                foreach (var u in all[t]) if (u != null && u.isPlayer) return 1 - t;
            }
            return -1;
        }

        // Redirecting units while they file out of camp hangs the game's march and its Skip March button.
        static bool Marching(int t)
        {
            var bd = Ref.battleAndDeploy;
            if (bd != null && bd.isSkippingCampMarch) return true;
            foreach (var u in UnitsListBattle._units[t]) if (Alive(u) && u.isCampMarch) return true;
            return false;
        }

        // The game's own 256 x 256 terrain grid. Per point: R = 255 city, G > 10 forest, B > 10 water (deeper = higher), A = height.
        static readonly string session = DateTime.UtcNow.Ticks.ToString(CultureInfo.InvariantCulture);
        static string GroundId() { var g = Ref.battlemapTerrain; return g != null && g.terrainDataReady && g._terrainData != null ? session + "-" + battle.ToInt64().ToString(C) : null; }
        internal static string Ground()
        {
            string id = GroundId();
            if (id == null) return "{\"id\":null}";
            var g = Ref.battlemapTerrain; var d = g._terrainData; int n = d.Length, res = (int)Math.Round(Math.Sqrt(n));
            var b = new byte[n * 4];
            for (int i = 0; i < n; i++) { var c = d[i]; b[i * 4] = c.r; b[i * 4 + 1] = c.g; b[i * 4 + 2] = c.b; b[i * 4 + 3] = c.a; }
            return "{\"id\":" + Q(id) + ",\"res\":" + res + ",\"x0\":" + N(g._worldMin.x) + ",\"y0\":" + N(g._worldMin.y) + ",\"size\":" + N(1f / g._invWorldSize) + ",\"rgba\":\"" + Convert.ToBase64String(b) + "\"}";
        }

        // The game's own test. It stores the answer (isBehindEnemyLines) only for legions led by its AI, so ask it directly.
        static bool Behind(UnitMovement u, int t)
        {
            try { return u.isBehindEnemyLines || Ref.battleManager != null && Ref.battleManager.Is_UnitBehindEnemyLines(u, t); } catch { return false; }
        }
        static readonly Dictionary<int, int> freed = new Dictionary<int, int>(); // unit -> its AI level before "free"

        // The game's own rule for both sides: a unit may stand anywhere behind the front edge of its deployment area.
        static bool DeployLine(int t, out Vector2 at, out Vector2 dir)
        {
            at = dir = Vector2.zero;
            var bd = Ref.battleAndDeploy;
            if (bd == null || startedAt >= 0 || DeployOpen == IntPtr.Zero || bd.Pointer != DeployOpen || bd._deployAreas == null || t < 0 || t >= bd._deployAreas.Length || bd._deployAreas[t] == null) return false;
            var tr = bd._deployAreas[t].transform; var p = tr.position; var up = tr.up;
            at = new Vector2(p.x, p.y); dir = new Vector2(up.x, up.y).normalized;
            return true;
        }
        static float Over(Vector2 p, float width, Vector2 at, Vector2 dir) { return (p.x - at.x) * dir.x + (p.y - at.y) * dir.y + width; }

        // "ID,X,Y,ROT;ID,X,Y,ROT". All or nothing: checks the line, lets the game's own routine move units off obstacles and off each other, checks again.
        static int Deploy(string spec, int foe, List<string> errs)
        {
            Vector2 at, dir;
            if (!DeployLine(foe, out at, out dir)) { errs.Add(Q(startedAt >= 0 ? "too late: the battle has started" : "the armies are not on the field yet: the human is still placing their camp")); return 0; }
            var army = UnitsListBattle._units[foe]; var want = new Dictionary<int, float[]>();
            foreach (var w in spec.Split(';')) { var q = w.Split(','); want[int.Parse(q[0], C)] = new[] { F(q[1]), F(q[2]), F(q[3]) }; }
            var g = Ref.battlemapTerrain; float x0 = g._worldMin.x, y0 = g._worldMin.y, size = 1f / g._invWorldSize;
            var list = new Il2CppSystem.Collections.Generic.List<UnitFormationPos>(); var who = new List<int>();
            for (int pass = 0; pass < 2; pass++) // units that stay put first, so that the moved ones give way
                for (int i = 0; i < army.Length; i++)
                {
                    var u = army[i]; if (!Alive(u) || want.ContainsKey(i) != (pass == 1)) continue;
                    var tp = u.transform.position; var p = new Vector2(tp.x, tp.y); float rot = u.transform.eulerAngles.z;
                    if (pass == 1)
                    {
                        var v = want[i]; p = new Vector2(v[0], v[1]); rot = v[2];
                        float over = Over(p, u.myWidth, at, dir);
                        if (over > 0) errs.Add(Q("U" + i + " would stand " + N(over) + " in front of the deployment line"));
                        if (!(p.x > x0 + 1 && p.y > y0 + 1 && p.x < x0 + size - 1 && p.y < y0 + size - 1)) errs.Add(Q("U" + i + " would stand off the map"));
                    }
                    list.Add(new UnitFormationPos(u, p, rot)); who.Add(i);
                }
            foreach (var id in want.Keys) if (!who.Contains(id)) errs.Add(Q("no living unit U" + id));
            if (errs.Count > 0) return 0;
            if (!Ref.playerControllerBattle.Try_ResolveClickFormationPositions(list)) { errs.Add(Q("not enough free space there")); return 0; }
            for (int n = 0; n < list.Count; n++)
                if (Over(list[n].unitPos, army[who[n]].myWidth, at, dir) > 0.01f && want.ContainsKey(who[n])) { errs.Add(Q("no room for U" + who[n] + " behind the deployment line there")); return 0; }
            int moved = 0;
            for (int n = 0; n < list.Count; n++)
            {
                var u = army[who[n]]; if (!want.ContainsKey(who[n])) continue;
                var p = list[n].unitPos;
                u.transform.SetPositionAndRotation(new Vector3(p.x, p.y, u.transform.position.z), Quaternion.Euler(0, 0, list[n].unitRot));
                for (int k = 0; k < u._pos_battlePlan.Length; k++) u.Set_BattlePlansPosRot(k); // where it marches to when it leaves camp
                moved++;
            }
            try { Ref.battleManager.VisibilityMap_Deploy(); } catch (Exception e) { Plugin.L.LogWarning(e.Message); }
            return moved;
        }

        static string State()
        {
            var all = UnitsListBattle._units;
            var s = new StringBuilder("{\"battle\":true");
            int foe = EnemyTeamOfPlayer();
            if (foe >= 0 && startedAt >= 0) See(foe);
            string phase = Phase(foe), why = Blocked(phase);
            Vector2 lineAt, lineDir;
            if (phase == "deployment") s.Append(",\"deploy\":").Append(DeployLine(foe, out lineAt, out lineDir)
                ? "{\"x\":" + N(lineAt.x) + ",\"y\":" + N(lineAt.y) + ",\"dx\":" + N(lineDir.x) + ",\"dy\":" + N(lineDir.y) + "}" : "null");
            s.Append(",\"battleId\":").Append(Q(BattleId)).Append(",\"canSay\":").Append(B(Banner.It != null)).Append(",\"canHear\":").Append(B(Chat.On)).Append(",\"heard\":[").Append(string.Join(",", heard)).Append(']');
            s.Append(",\"version\":3,\"phase\":").Append(Q(phase)).Append(",\"ordersAllowed\":").Append(B(why == null)).Append(",\"blocked\":").Append(Q(why));
            s.Append(",\"finished\":").Append(B(phase == "finished"));
            if (ended) s.Append(",\"winner\":").Append(Q(winner == foe ? "me" : winner == 1 - foe ? "them" : "nobody")).Append(",\"endReason\":").Append(Q(endReason));
            if (phase == "camp_march")
            {
                // Units keep the march flag until the last one arrives, so "halted" means standing still after setting out.
                int inCamp = 0, halted = 0, total = 0; var walking = new List<string>();
                var army = UnitsListBattle._units[foe];
                for (int i = 0; i < army.Length; i++)
                {
                    if (!Alive(army[i])) continue;
                    total++; Step st;
                    if (!setOut.Contains(i)) inCamp++;
                    else if (steps.TryGetValue(i, out st) && Time.time - st.moved < 15f) walking.Add(i.ToString(C));
                    else halted++;
                }
                s.Append(",\"march\":{\"total\":").Append(total).Append(",\"inCamp\":").Append(inCamp).Append(",\"halted\":").Append(halted);
                s.Append(",\"seconds\":").Append(N(marchFrom < 0 ? 0 : Time.time - marchFrom)).Append(",\"walking\":[").Append(string.Join(",", walking)).Append("]}");
            }
            s.Append(",\"myTeam\":").Append(foe).Append(",\"controlled\":").Append(B(foe >= 0 && Controls(foe)));
            s.Append(",\"aiTicks\":").Append(AiTicks).Append(",\"aiHeld\":").Append(AiHeld);
            s.Append(",\"timeScale\":").Append(N(Time.timeScale)).Append(",\"time\":").Append(N(Time.time));
            s.Append(",\"realSpeed\":").Append(N(realSpeed)).Append(",\"fps\":").Append(N(fps)).Append(",\"modMs\":").Append(N(modMs)).Append(",\"maxStep\":").Append(N(Time.maximumDeltaTime)).Append(",\"fixedStep\":").Append(N(Time.fixedDeltaTime));
            if (Ref.battleAndDeploy != null) s.Append(",\"speedButton\":").Append(Ref.battleAndDeploy.currentGameSpeed);
            s.Append(",\"marching\":").Append(B(foe >= 0 && Marching(foe)));
            var ai = foe >= 0 && Ref._battleAI != null && foe < Ref._battleAI.Length ? Ref._battleAI[foe] : null;
            if (ai != null) s.Append(",\"objective\":").Append(Q(ai.objectiveAI.ToString()));
            // The AI only learns who its general is when the battle starts, so look it up while deploying.
            var general = ai != null && ai.commanderUnit != null ? ai.commanderUnit.Pointer : IntPtr.Zero; UnitMovement chief;
            if (general == IntPtr.Zero && phase == "deployment" && foe >= 0 && UnitsListBattle.dic_commanders != null && UnitsListBattle.dic_commanders.TryGetValue(foe, out chief) && chief != null) general = chief.Pointer;
            s.Append(",\"groundId\":").Append(Q(GroundId()));
            s.Append(",\"units\":[");
            bool first = true;
            var ids = new Dictionary<IntPtr, int>();
            if (foe >= 0) for (int i = 0; i < all[1 - foe].Length; i++) { var e = all[1 - foe][i]; if (e != null) ids[e.Pointer] = i; }
            // Fair play: a hidden opposing unit stays exactly as last seen, even if it has since routed or died.
            foreach (var kv in seen)
            {
                var g = kv.Value; if (!g.lost) continue;
                if (!first) s.Append(','); first = false;
                s.Append("{\"id\":").Append(kv.Key).Append(",\"mine\":false,\"hidden\":true,\"x\":").Append(N(g.x)).Append(",\"y\":").Append(N(g.y));
                s.Append(",\"type\":").Append(Q(g.type)).Append(",\"cls\":").Append(Q(g.cls)).Append(",\"routing\":").Append(B(g.routing));
                s.Append(",\"soldiers\":").Append(N(g.soldiers)).Append(",\"age\":").Append(N(Time.time - g.time)).Append(",\"legion\":").Append(g.legion).Append('}');
            }
            for (int t = 0; all != null && t < all.Length; t++)
            {
                if (all[t] == null) continue;
                for (int i = 0; i < all[t].Length; i++)
                {
                    var u = all[t][i];
                    if (!Alive(u)) continue;
                    bool mine = t == foe;
                    if (!mine && (u.isHidden || phase == "deployment")) continue;
                    if (!first) s.Append(','); first = false;
                    var p = u.myPos;
                    if (phase == "deployment") { var tp = u.transform.position; p = new Vector2(tp.x, tp.y); }
                    s.Append("{\"id\":").Append(i).Append(",\"mine\":").Append(B(mine)).Append(",\"hidden\":").Append(B(u.isHidden));
                    s.Append(",\"x\":").Append(N(p.x)).Append(",\"y\":").Append(N(p.y));
                    s.Append(",\"type\":").Append(Q(TypeOf(u)));
                    s.Append(",\"cls\":").Append(Q(ClassOf(u)));
                    s.Append(",\"routing\":").Append(B(u.startedRetreat));
                    if (u.myTransform != null) s.Append(",\"facing\":").Append(N(u.myTransform.eulerAngles.z)); // where it really points; rot is only a target
                    if (Behind(u, t)) s.Append(",\"behind\":true"); // the game's own judgement
                    {
                        s.Append(",\"rot\":").Append(N(u.rot_target)).Append(",\"soldiers\":").Append(N(u.stat_soldiers)).Append(",\"max\":").Append(N(u.stat_maxSoldiers));
                        s.Append(",\"combat\":").Append(B(u.inCombat)).Append(",\"moving\":").Append(B(u.isMoving)).Append(",\"width\":").Append(N(u.myWidth));
                        s.Append(",\"height\":").Append(u.myHeight).Append(",\"forest\":").Append(B(u.isForest)).Append(",\"water\":").Append(N(u.isWater ? u.waterValue : 0f));
                    }
                    if (mine)
                    {
                        s.Append(",\"morale\":").Append(N(u.morale)).Append(",\"stamina\":").Append(N(u.stamina)).Append(",\"org\":").Append(N(u.organization));
                        s.Append(",\"ammo\":").Append(u.current_Ammo).Append(",\"range\":").Append(N(u.stat_RangeDistance));
                        s.Append(",\"ox\":").Append(N(u.pos_ordered.x)).Append(",\"oy\":").Append(N(u.pos_ordered.y));
                        s.Append(",\"hq\":").Append(B(general != IntPtr.Zero && general == u.Pointer));
                        s.Append(",\"speed\":").Append(N(u.maxCurrentSpeed)).Append(",\"orderT\":").Append(N(u.time_lastReceivedOrder));
                        s.Append(",\"why\":").Append(Q(u.moveReason.ToString())).Append(",\"disengaging\":").Append(B(u.isDisengaging));
                        if (freed.ContainsKey(i)) s.Append(",\"free\":true");
                        s.Append(",\"waiting\":").Append(B(u.isNavigationWaiting || u.isObstacleRecovery));
                        var te = u.targetedEnemy; int ti;
                        if (te != null && !te.isHidden && ids.TryGetValue(te.Pointer, out ti)) s.Append(",\"target\":").Append(ti);
                    }
                    s.Append(",\"legion\":").Append(u.myGeneralIndex.y).Append('}');
                }
            }
            return s.Append("]}").ToString();
        }

        static UnitList Units(string ids, int t)
        {
            var l = new UnitList();
            foreach (var x in ids.Split(','))
            {
                int i = int.Parse(x, C);
                var arr = UnitsListBattle._units[t];
                if (i >= 0 && i < arr.Length && Alive(arr[i]) && !arr[i].startedRetreat) l.Add(arr[i]);
            }
            return l;
        }
        static float F(string s) { return float.Parse(s, C); }

        // Orders, one per line (ids are comma separated):
        //   hold                          keep command, no new order (heartbeat)
        //   release                       give the army back to the game's AI
        //   attack IDS TARGET             attack opposing unit TARGET
        //   form IDS X Y ROT              move as a formation centred on X Y
        //   path IDS SPEED X,Y;X,Y;...    march along waypoints
        //   dir IDS DIST DX DY            advance keeping formation
        //   say TEXT                      show TEXT on the human's screen for a few seconds (in any phase)
        //   deploy ID,X,Y,ROT;...         place units, only while both armies are being deployed
        //   free IDS / join IDS           stop / resume the unit AI calling these units back to their legion
        static string Execute(string text)
        {
            int foe = EnemyTeamOfPlayer();
            var ai = foe >= 0 && Ref._battleAI != null && foe < Ref._battleAI.Length ? Ref._battleAI[foe] : null;
            string phase = Phase(foe), why = Blocked(phase);
            int extra = 0; var early = new List<string>(); var rest = new List<string>();
            foreach (var raw in text.Split('\n'))
            {
                var l = raw.Trim(); if (l.Length == 0) continue;
                if (l.StartsWith("say ")) { if (Banner.Show(l.Substring(4))) extra++; else early.Add(Q("on-screen messages are not available")); }
                else if (l.StartsWith("deploy ")) { try { extra += Deploy(l.Substring(7), foe, early); } catch (Exception e) { Plugin.L.LogError(e); early.Add(Q(e.Message)); } }
                else rest.Add(l);
            }
            if (rest.Count == 0) return "{\"ok\":" + extra + ",\"errors\":[" + string.Join(",", early) + "]}";
            text = string.Join("\n", rest);
            if (why != null) { lastContact = -999f; return "{\"ok\":0,\"phase\":" + Q(phase) + ",\"error\":" + Q(why) + ",\"errors\":[" + Q(why) + "]}"; }
            if (ai == null) return "{\"ok\":0,\"error\":\"no enemy AI in this battle\",\"errors\":[\"no enemy AI in this battle\"]}";
            team = foe; lastContact = Time.realtimeSinceStartup;
            int ok = extra; var errs = early;
            foreach (var raw in text.Split('\n'))
            {
                var line = raw.Trim();
                if (line.Length == 0) continue;
                try
                {
                    var a = line.Split(' ');
                    if (a[0] == "hold") { ok++; continue; }
                    if (a[0] == "release") { lastContact = -999f; ok++; continue; }
                    var us = Units(a[1], foe);
                    if (us.Count == 0) { errs.Add(Q("no living units: " + line)); continue; }
                    if (a[0] == "free" || a[0] == "join")
                    {
                        // The game recalls a unit to its legion only at AI level 2. Level 1 keeps its other reflexes.
                        foreach (var x in a[1].Split(','))
                        {
                            int i = int.Parse(x, C), was; var u = UnitsListBattle._units[foe][i];
                            if (a[0] == "free") { if (u.lvlAI == 2) { freed[i] = 2; u.lvlAI = 1; } }
                            else if (freed.TryGetValue(i, out was)) { u.lvlAI = was; freed.Remove(i); }
                        }
                    }
                    else if (a[0] == "attack")
                    {
                        int ti = int.Parse(a[2], C);
                        var foes = UnitsListBattle._units[1 - foe];
                        if (ti < 0 || ti >= foes.Length || !Alive(foes[ti]) || foes[ti].isHidden) { errs.Add(Q("bad or unseen target: " + line)); continue; }
                        ai.Order_UnitsAttack(us, foes[ti]);
                    }
                    else if (a[0] == "form") ai.Order_MoveAndRotate(us, new Vector2(F(a[2]), F(a[3])), F(a[4]));
                    else if (a[0] == "dir") ai.Order_UnitsMove_ToDir(us, F(a[2]), new Vector2(F(a[3]), F(a[4])).normalized);
                    else if (a[0] == "path")
                    {
                        var p = new Il2CppSystem.Collections.Generic.List<Vector2>();
                        foreach (var w in a[3].Split(';')) { var q = w.Split(','); p.Add(new Vector2(F(q[0]), F(q[1]))); }
                        ai.Order_UnitsMove_Path(us, p, int.Parse(a[2], C));
                    }
                    else { errs.Add(Q("unknown order: " + line)); continue; }
                    ok++;
                }
                catch (Exception e) { Plugin.L.LogError(line + " -> " + e); errs.Add(Q(line + ": " + e.Message)); }
            }
            return "{\"ok\":" + ok + ",\"errors\":[" + string.Join(",", errs) + "]}";
        }
    }
}

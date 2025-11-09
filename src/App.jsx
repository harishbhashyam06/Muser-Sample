import React, { useEffect, useMemo, useRef, useState, createContext, useContext } from "react";
import { BrowserRouter, Routes, Route, Link, useNavigate, useLocation } from "react-router-dom";
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip } from "recharts";

/**
 * MUSER – Audius Edition (no Spotify)
 * -----------------------------------
 * - Search and stream tracks using the Audius public API
 * - HTML5 <audio> player (play/pause/seek/volume)
 * - Mood logging, sessions, insights, history, playlist (local)
 * - No auth required, all data in localStorage
 *
 * Notes:
 * • We resolve a healthy Audius discovery node at startup (fallback available).
 * • Track shape: { uri, title, artist, duration(ms), streamUrl }
 */

// ===================== CONFIG =====================
const DEFAULT_AUDIOUS_HOST = "https://discoveryprovider.audius.co"; // fallback host

const MOODS = [
  { id: "energized", label: "Energized" },
  { id: "happy",     label: "Happy" },
  { id: "calm",      label: "Calm" },
  { id: "stressed",  label: "Stressed" },
  { id: "sad",       label: "Sad" },
];

const MOOD_QUERY = {
  energized: "dance",
  happy: "pop",
  calm: "lofi",
  stressed: "ambient",
  sad: "acoustic"
};

// Demo seeds (used in Mood page quick-pick and initial Songs list)
const DEMO_SONGS = [
  { uri:"demo:calm_morning",    title:"Calm Morning",    artist:"Lo-Fi Lab",     duration:192000, streamUrl:"" },
  { uri:"demo:focus_flow",      title:"Focus Flow",      artist:"Beat Garden",    duration:176000, streamUrl:"" },
  { uri:"demo:uplift",          title:"Uplift",          artist:"Sunrise Synths", duration:245000, streamUrl:"" },
];

// ===================== STORAGE & ANALYTICS =====================
const LS_EVENTS_KEY   = "muser_events_v4";
const LS_SETTINGS_KEY = "muser_settings_v1"; // { goal, defaultMinutes, onboardingSeen }
const LS_PLAYLIST_KEY = "muser_playlist_v1"; // [{uri,title,artist,duration,streamUrl}]

function loadLS(key, def=null){ try{ return JSON.parse(localStorage.getItem(key) ?? "null") ?? def; }catch{ return def; } }
function saveLS(key, val){ localStorage.setItem(key, JSON.stringify(val)); }

function loadEvents(){ return loadLS(LS_EVENTS_KEY, []); }
function saveEvents(evts){ saveLS(LS_EVENTS_KEY, evts); }
function logEvent(e){ const all = loadEvents(); all.push({ ts: Date.now(), ...e }); saveEvents(all); }
function clearEvents(){ localStorage.removeItem(LS_EVENTS_KEY); }

function computeStats(){
  const events = loadEvents();
  const totals = { play:0, pause:0, skip:0, mood_log:0, session_start:0, session_end:0 };
  const perTrack = {}; // uri -> { title, play, pause, skip, lastTs }
  for(const e of events){
    if(e.type in totals) totals[e.type]++;
    if(e.uri){
      perTrack[e.uri] = perTrack[e.uri] || { title: e.title||e.uri, play:0, pause:0, skip:0, lastTs:0 };
      if(e.type in perTrack[e.uri]) perTrack[e.uri][e.type]++;
      perTrack[e.uri].lastTs = Math.max(perTrack[e.uri].lastTs, e.ts);
    }
  }
  const topPlayed  = Object.entries(perTrack).sort((a,b)=>b[1].play-a[1].play).slice(0,5);
  const topSkipped = Object.entries(perTrack).sort((a,b)=>b[1].skip-a[1].skip).slice(0,5);
  return { events, totals, perTrack, topPlayed, topSkipped };
}

function moodTrendData(days=7){
  const events = loadEvents().filter(e=>e.type==='mood_log');
  const end = new Date();
  const start = new Date(); start.setDate(end.getDate() - (days-1));
  const byDay = {};
  for(let i=0;i<days;i++){ const d=new Date(start); d.setDate(start.getDate()+i); const key=d.toISOString().slice(0,10); byDay[key]={ date:key, total:0 }; }
  for(const e of events){ const key=new Date(e.ts).toISOString().slice(0,10); if(byDay[key]){ byDay[key].total++; byDay[key][e.mood]=(byDay[key][e.mood]||0)+1; }}
  return Object.values(byDay);
}

function exportCSV(){
  const rows = [["time","type","uri","title","mood","extra"]];
  for(const e of loadEvents()){
    rows.push([new Date(e.ts).toISOString(), e.type, e.uri||"", e.title||"", e.mood||"", e.extra||""]);
  }
  const csv = rows.map(r=>r.map(x=>`"${String(x).replaceAll('"','""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], {type:"text/csv"});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href=url; a.download='muser_history.csv'; a.click(); URL.revokeObjectURL(url);
}

function formatMs(ms){ const s=Math.floor((ms||0)/1000); const m=Math.floor(s/60); const r=s%60; return `${m}:${String(r).padStart(2,'0')}`; }

// ===================== TOASTS =====================
const ToastCtx = createContext(null);
function useToast(){ return useContext(ToastCtx); }
function ToastProvider({children}){
  const [toasts, setToasts] = useState([]);
  function pushToast(text, kind="info"){ const id=crypto.randomUUID(); setToasts(t=>[...t,{id,text,kind}]); setTimeout(()=>setToasts(t=>t.filter(x=>x.id!==id)), 3000); }
  return (
    <ToastCtx.Provider value={{ pushToast }}>
      {children}
      <div className="fixed top-3 right-3 space-y-2 z-50">
        {toasts.map(t=> (
          <div key={t.id} className={`px-3 py-2 rounded-lg shadow border text-sm ${t.kind==='error'?'bg-red-50 border-red-200':'bg-white'}`}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ===================== AUDIOUS HOST RESOLUTION =====================
async function resolveAudiusHost(){
  // Try the resolver (returns list of healthy discovery nodes). If it fails, use default.
  try{
    const res = await fetch("https://api.audius.co");
    const j = await res.json();
    const list = j?.data;
    if (Array.isArray(list) && list.length > 0) {
      // pick the first for simplicity
      return list[0];
    }
  }catch(_e){}
  return DEFAULT_AUDIOUS_HOST;
}

// ===================== AUDIOUS API =====================
async function audiusSearch(host, query) {
  const url = `${host}/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=muser`;
  const res = await fetch(url);
  if(!res.ok) throw new Error("Audius search failed");
  const json = await res.json();
  const items = (json.data || []).map(t => ({
    uri: `audius:${t.id}`,
    title: t.title,
    artist: t.user?.name || "Unknown",
    // t.duration is seconds (often present); convert to ms; fallback unknown lengths to ~3:00
    duration: (typeof t.duration === "number" ? t.duration*1000 : 180000),
    streamUrl: `${host}/v1/tracks/${t.id}/stream?app_name=muser`
  }));
  return items;
}

async function audiusRecs(host, mood) {
  const q = MOOD_QUERY[mood] || "lofi";
  const url = `${host}/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=muser`;
  const res = await fetch(url);
  if(!res.ok) throw new Error("Audius recommendations failed");
  const json = await res.json();
  return (json.data || []).slice(0, 12).map(t => ({
    uri: `audius:${t.id}`,
    title: t.title,
    artist: t.user?.name || "Unknown",
    duration: (typeof t.duration === "number" ? t.duration*1000 : 180000),
    streamUrl: `${host}/v1/tracks/${t.id}/stream?app_name=muser`
  }));
}

// ===================== PLAYER (HTML5 AUDIO) =====================
const PlayerCtx = createContext(null);
function usePlayer(){ return useContext(PlayerCtx); }

function PlayerProvider({ children }){
  const { pushToast } = useToast();
  const [current, setCurrent] = useState(null);    // { uri,title,artist,duration,streamUrl }
  const [position, setPosition] = useState(0);     // ms
  const [volume, setVol] = useState(70);
  const [isPlaying, setIsPlaying] = useState(false);
  const audioRef = useRef(new Audio());

  // volume & time tracking
  useEffect(()=>{
    const audio = audioRef.current;
    audio.volume = volume/100;
    const onTime = () => setPosition(audio.currentTime * 1000);
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onPause);
    return ()=>{
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onPause);
    };
  }, []);

  async function play(track){
    try{
      if(!track?.streamUrl){ pushToast("This demo track has no stream URL (use Search/Recommend).", "error"); return; }
      const audio = audioRef.current;
      // If same track, just (re)play; else load the new URL
      const switchTrack = current?.streamUrl !== track.streamUrl;
      if (switchTrack) {
        setCurrent(track);
        setPosition(0);
        audio.src = track.streamUrl;
      }
      await audio.play();
      logEvent({ type:'play', uri: track.uri, title: track.title });
    }catch(e){
      pushToast("Playback failed (maybe CORS or network). Try another track.", "error");
    }
  }

  async function pause(){
    audioRef.current.pause();
    if(current) logEvent({ type:'pause', uri: current.uri, title: current.title });
  }

  async function seek(ms){
    const audio = audioRef.current;
    audio.currentTime = Math.max(0, (ms||0))/1000;
    setPosition(audio.currentTime * 1000);
  }

  // For Skip in NowPlaying: pick next from a tiny rotating list (DEMO_SONGS stand-in)
  function skip(){
    if(!current){ return; }
    const idx = DEMO_SONGS.findIndex(s=>s.uri===current.uri);
    const next = DEMO_SONGS[(idx+1) % DEMO_SONGS.length];
    // next has no real streamUrl; Skip is mostly for logging in demo lists
    logEvent({ type:'skip', uri: current.uri, title: current.title });
    setCurrent(next);
    setPosition(0);
    setIsPlaying(false);
  }

  const value = { current, setCurrent, position, volume, setVol, isPlaying, play, pause, seek, skip, ready: true };
  return <PlayerCtx.Provider value={value}>{children}</PlayerCtx.Provider>;
}

// ===================== UI SHARED =====================
function PerTrackCounts({ uri }){
  const { perTrack } = computeStats();
  const t = perTrack[uri];
  return <div className="text-[11px] text-gray-600 mt-1">{t?<>Plays: {t.play||0} • Pauses: {t.pause||0} • Skips: {t.skip||0}</>: "No history yet"}</div>;
}

function Duration({ms}){ return <span>{formatMs(ms||0)}</span>; }

// ===================== NOW PLAYING BAR =====================
function NowPlayingBar(){
  const { current, ready, play, pause, seek, position, volume, setVol, skip, isPlaying } = usePlayer();
  const [seekLocal, setSeekLocal] = useState(position);
  useEffect(()=> setSeekLocal(position), [position]);

  return (
    <div className="fixed bottom-3 left-1/2 -translate-x-1/2 w-[95%] md:w-[960px] bg-white/95 backdrop-blur border shadow-lg rounded-2xl px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium truncate">{current?current.title:"Nothing selected"}</div>
          <div className="text-xs text-gray-500 truncate">{current?current.artist:"Audius • No login required"}</div>
        </div>
        <div className="flex items-center gap-2">
          <button className="border rounded-xl px-3 py-1 text-sm" onClick={()=>current&&pause()} disabled={!ready || !current}>Pause ⏸</button>
          <button className="border rounded-xl px-3 py-1 text-sm" onClick={()=>current&&play(current)} disabled={!ready || !current}>{isPlaying? "Replay ▶" : "Play ▶"}</button>
          <button className="border rounded-xl px-3 py-1 text-sm" onClick={skip} disabled={!current}>Skip ⏭</button>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 items-center">
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-gray-500">{formatMs(seekLocal)}</span>
          <input type="range" min={0} max={current?.duration||0} value={seekLocal} onChange={e=>setSeekLocal(Number(e.target.value))} onMouseUp={()=>seek(seekLocal)} className="w-full" />
          <span className="text-[11px] text-gray-500">{formatMs(current?.duration||0)}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[12px]">🔊</span>
          <input type="range" min={0} max={100} value={volume} onChange={e=>setVol(Number(e.target.value))} className="w-full" />
          <span className="text-[11px] text-gray-500">{volume}%</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-gray-500">Using Audius API</span>
        </div>
      </div>
    </div>
  );
}

// ===================== PLAYLIST (LOCAL) =====================
function usePlaylist(){
  const [list, setList] = useState(()=> loadLS(LS_PLAYLIST_KEY, []));
  useEffect(()=> saveLS(LS_PLAYLIST_KEY, list), [list]);
  function add(track){ if(!list.find(t=>t.uri===track.uri)) setList([...list, track]); }
  function remove(uri){ setList(list.filter(t=>t.uri!==uri)); }
  function clear(){ setList([]); }
  return { list, add, remove, clear };
}

// ===================== SHELL =====================
function Shell({ children }){
  const navigate = useNavigate();
  const stats = computeStats();
  const settings = loadLS(LS_SETTINGS_KEY, { goal:"calm", defaultMinutes:15, onboardingSeen:false });
  const [seen, setSeen] = useState(settings.onboardingSeen);
  useEffect(()=> saveLS(LS_SETTINGS_KEY, { ...settings, onboardingSeen: seen }), [seen]);

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 pb-28">
      <header className="sticky top-0 z-10 bg-white/90 backdrop-blur border-b">
        <div className="mx-auto max-w-6xl px-4 py-3 flex items-center gap-4">
          <button onClick={()=>navigate('/')} className="font-semibold text-xl">MUSER</button>
          <nav className="ml-auto flex items-center gap-3 text-sm">
            <Link className="px-3 py-1.5 rounded-lg hover:bg-gray-100" to="/songs">Songs</Link>
            <Link className="px-3 py-1.5 rounded-lg hover:bg-gray-100" to="/recommend">Recommend</Link>
            <Link className="px-3 py-1.5 rounded-lg hover:bg-gray-100" to="/mood">Mood</Link>
            <Link className="px-3 py-1.5 rounded-lg hover:bg-gray-100" to="/insights">Insights</Link>
            <Link className="px-3 py-1.5 rounded-lg hover:bg-gray-100" to="/history">History</Link>
            <Link className="px-3 py-1.5 rounded-lg hover:bg-gray-100" to="/playlist">Playlist</Link>
            <Link className="px-3 py-1.5 rounded-lg hover:bg-gray-100" to="/settings">Settings</Link>
          </nav>
          <div className="flex items-center gap-3 text-xs text-gray-600">
            <span>Plays: {stats.totals.play}</span>
            <span>Pauses: {stats.totals.pause}</span>
            <span>Skips: {stats.totals.skip}</span>
            <span className="ml-2 text-sm rounded-xl border px-3 py-1.5 bg-gray-50">Audius Mode</span>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
      {!seen && <Onboarding onClose={()=>setSeen(true)} />}
      <NowPlayingBar />
    </div>
  );
}

function Onboarding({ onClose }){
  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-40">
      <div className="bg-white rounded-2xl shadow-xl w-[95%] max-w-xl p-6">
        <h3 className="text-xl font-semibold">Welcome to MUSER 👋</h3>
        <p className="text-sm text-gray-600 mt-2">Search, play, and log moods using the Audius API. No login required. All data stays on this device.</p>
        <ul className="text-sm list-disc pl-5 mt-3 space-y-1">
          <li>Use <b>Songs</b> to search Audius.</li>
          <li>Try <b>Recommend</b> to fetch mood-based results.</li>
          <li>Check <b>Insights</b> for trends & top songs.</li>
        </ul>
        <div className="mt-4 flex justify-end">
          <button className="border rounded-lg px-4 py-2" onClick={onClose}>Let’s go</button>
        </div>
      </div>
    </div>
  );
}

// ===================== PAGES =====================
function Home(){
  const navigate = useNavigate();
  const stats = computeStats();
  const settings = loadLS(LS_SETTINGS_KEY, { goal:"calm", defaultMinutes:15 });
  return (
    <div className="grid md:grid-cols-2 gap-6">
      <div className="rounded-2xl border bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold">Welcome to MUSER</h1>
        <p className="mt-2 text-sm text-gray-600">A smart music & mood companion powered by Audius.</p>
        <div className="mt-4 flex gap-3">
          <button className="rounded-2xl border px-4 py-2 hover:bg-gray-50" onClick={()=>navigate('/mood')}>Start session</button>
          <button className="rounded-2xl border px-4 py-2 hover:bg-gray-50" onClick={()=>navigate('/recommend')}>Get recommendations</button>
        </div>
      </div>
      <div className="rounded-2xl border bg-white p-6 shadow-sm text-sm">
        <h2 className="font-semibold mb-2">Today</h2>
        <ul className="list-disc pl-5 space-y-1">
          <li>Total plays: {stats.totals.play}</li>
          <li>Total pauses: {stats.totals.pause}</li>
          <li>Total skips: {stats.totals.skip}</li>
          <li>Goal: <b>{settings.goal}</b> • Default session: <b>{settings.defaultMinutes} min</b></li>
        </ul>
      </div>
    </div>
  );
}

function Songs(){
  const { ready, play, setCurrent } = usePlayer();
  const { pushToast } = useToast();
  const [host, setHost] = useState(DEFAULT_AUDIOUS_HOST);
  const [q, setQ] = useState("");
  const [results, setResults] = useState(DEMO_SONGS); // replaced when search succeeds

  useEffect(()=>{ (async()=> setHost(await resolveAudiusHost()))(); }, []);

  async function search(){
    try{
      const items = await audiusSearch(host, q || "lofi");
      setResults(items.length ? items : DEMO_SONGS);
    }catch(e){ pushToast("Search failed", 'error'); }
  }

  async function playSong(song){
    setCurrent(song);
    await play(song);
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <input className="w-full rounded-xl border px-3 py-2" placeholder="Search Audius tracks…" value={q} onChange={e=>setQ(e.target.value)} />
        <button className="rounded-xl border px-3 py-2" onClick={search}>Search</button>
      </div>
      <div className="grid md:grid-cols-2 gap-3">
        {results.map((s,i)=> (
          <div key={(s.uri||"demo")+String(i)} className="rounded-xl border bg-white p-4 flex items-center justify-between">
            <div className="min-w-0">
              <div className="font-medium truncate">{s.title}</div>
              <div className="text-xs text-gray-600 truncate">{s.artist} • <Duration ms={s.duration}/></div>
              <PerTrackCounts uri={s.uri||`demo:${i}`} />
            </div>
            <div className="flex gap-2">
              <button className="rounded-xl border px-3 py-1.5" disabled={!ready || !s.streamUrl} onClick={()=>playSong(s)}>Play ▶</button>
              <AddToPlaylistButton track={s} />
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-gray-500">Node: {host.replace(/^https?:\/\//,"")}</p>
    </div>
  );
}

function Recommend(){
  const { ready, play, setCurrent } = usePlayer();
  const { pushToast } = useToast();
  const [host, setHost] = useState(DEFAULT_AUDIOUS_HOST);
  const [mood, setMood] = useState("calm");
  const [list, setList] = useState([]);

  useEffect(()=>{ (async()=> setHost(await resolveAudiusHost()))(); }, []);

  async function getRecs(){
    try{
      const items = await audiusRecs(host, mood);
      setList(items);
      logEvent({ type:'mood_log', mood, extra:'recommendation_query_audius' });
    }catch(e){ pushToast("Recommendations failed", 'error'); }
  }

  async function playSong(song){
    setCurrent(song);
    await play(song);
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border bg-white p-4">
        <h2 className="font-semibold">Mood-based Recommendations</h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {MOODS.map(m => (
            <button key={m.id} className={`rounded-xl border px-3 py-1.5 text-sm ${mood===m.id?'bg-blue-50 border-blue-400':''}`} onClick={()=>setMood(m.id)}>{m.label}</button>
          ))}
          <button className="ml-auto rounded-xl border px-3 py-1.5" onClick={getRecs}>Get recommendations</button>
        </div>
      </div>
      <div className="grid md:grid-cols-2 gap-3">
        {list.map((s,i)=> (
          <div key={s.uri+String(i)} className="rounded-XL border bg-white p-4 flex items-center justify-between">
            <div className="min-w-0">
              <div className="font-medium truncate">{s.title}</div>
              <div className="text-xs text-gray-600 truncate">{s.artist} • <Duration ms={s.duration}/></div>
              <PerTrackCounts uri={s.uri} />
            </div>
            <div className="flex gap-2">
              <button className="rounded-xl border px-3 py-1.5" disabled={!ready || !s.streamUrl} onClick={()=>playSong(s)}>Play ▶</button>
              <AddToPlaylistButton track={s} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function AddToPlaylistButton({ track }){
  const { list, add, remove } = usePlaylist();
  const inList = !!list.find(t=>t.uri===track.uri);
  return inList ? (
    <button className="rounded-xl border px-3 py-1.5" onClick={()=>remove(track.uri)}>Remove</button>
  ) : (
    <button className="rounded-xl border px-3 py-1.5" onClick={()=>add(track)}>Add</button>
  );
}

function Playlist(){
  const { list, remove, clear } = usePlaylist();
  const { ready, play, setCurrent } = usePlayer();
  async function playAll(){
    if(!list.length) return;
    setCurrent(list[0]);
    await play(list[0]); // simple: start with first
    logEvent({ type:'play', uri:list[0].uri, title:list[0].title, extra:`playlist_size=${list.length}` });
  }
  return (
    <div className="rounded-2xl border bg-white p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold">Quick Playlist</h2>
        <div className="flex gap-2">
          <button className="rounded-xl border px-3 py-1.5" disabled={!ready || !list.length} onClick={playAll}>Play All ▶</button>
          <button className="rounded-xl border px-3 py-1.5" onClick={clear}>Clear</button>
        </div>
      </div>
      {!list.length ? <p className="text-sm text-gray-600 mt-3">No tracks yet. Add from Songs or Recommend.</p> : (
        <div className="mt-4 space-y-2">
          {list.map((t)=> (
            <div key={t.uri} className="flex items-center justify-between border rounded-xl p-3">
              <div>
                <div className="font-medium text-sm">{t.title}</div>
                <div className="text-xs text-gray-600">{t.artist} • <Duration ms={t.duration}/></div>
              </div>
              <div className="flex gap-2">
                <button className="rounded-xl border px-3 py-1.5" disabled={!t.streamUrl} onClick={()=>play(t)}>Play</button>
                <button className="rounded-xl border px-3 py-1.5" onClick={()=>remove(t.uri)}>Remove</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Mood(){
  const [mood, setMood] = useState(null);
  const [song, setSong] = useState(null);
  const [sessionRunning, setSessionRunning] = useState(false);
  const [startTs, setStartTs] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const navigate = useNavigate();

  useEffect(()=>{ let t; if(sessionRunning){ t=setInterval(()=> setElapsed(Date.now()-startTs), 1000); } return ()=>clearInterval(t); }, [sessionRunning, startTs]);

  function startSession(){ setSessionRunning(true); const ts=Date.now(); setStartTs(ts); setElapsed(0); logEvent({ type:'session_start', extra:'manual' }); }
  function endSession(){ setSessionRunning(false); const dur=Date.now()-startTs; logEvent({ type:'session_end', extra:`duration=${formatMs(dur)}` }); alert(`Session ended • ${formatMs(dur)}`); }

  const canContinue = mood && song;
  function handleLog(){ logEvent({ type:'mood_log', mood, uri:song?.uri, title:song?.title }); navigate('/insights',{ state:{ mood, song } }); }

  return (
    <div className="grid md:grid-cols-2 gap-6">
      <div className="rounded-2xl border bg-white p-6">
        <h2 className="text-xl font-semibold">1) How do you feel right now?</h2>
        <div className="mt-4 grid grid-cols-2 md:grid-cols-3 gap-3">
          {MOODS.map(m => (
            <button key={m.id} onClick={()=>setMood(m.id)} className={`rounded-xl border px-3 py-2 text-sm hover:bg-gray-50 ${mood===m.id?"ring-2 ring-blue-500":""}`}>{m.label}</button>
          ))}
        </div>
        {mood && <p className="mt-3 text-xs text-gray-600">Selected: <span className="font-medium">{MOODS.find(x=>x.id===mood)?.label}</span></p>}
        <div className="mt-6 border rounded-xl p-4">
          <div className="text-sm text-gray-600">Session timer</div>
          <div className="font-mono text-2xl mt-1">{formatMs(elapsed)}</div>
          <div className="mt-3 flex gap-2">
            {!sessionRunning ? <button className="rounded-xl border px-3 py-1.5" onClick={startSession}>Start</button> : <button className="rounded-xl border px-3 py-1.5" onClick={endSession}>Stop</button>}
          </div>
        </div>
      </div>
      <div className="rounded-2xl border bg-white p-6">
        <h2 className="text-xl font-semibold">2) Pick a track</h2>
        <p className="text-sm text-gray-600 mt-1">Use Songs/Recommend to explore, or pick from the demo below (no stream URL — for selection only).</p>
        <div className="mt-3 space-y-2">
          {DEMO_SONGS.map(s => (
            <div key={s.uri} className="flex items-center justify-between border rounded-xl p-3">
              <div>
                <div className="font-medium text-sm">{s.title}</div>
                <div className="text-xs text-gray-600">{s.artist} • <Duration ms={s.duration}/></div>
              </div>
              <button className="rounded-xl border px-3 py-1.5" onClick={()=>setSong(s)}>Choose</button>
            </div>
          ))}
        </div>
      </div>
      <div className="md:col-span-2 flex justify-end gap-3">
        <button className="rounded-xl border px-4 py-2" onClick={()=>navigate('/')}>Cancel</button>
        <button className={`rounded-xl px-4 py-2 text-white ${canContinue?"bg-blue-600 hover:bg-blue-700":"bg-gray-300 cursor-not-allowed"}`} disabled={!canContinue} onClick={handleLog}>Log & view insights</button>
      </div>
    </div>
  );
}

function Insights(){
  const location = useLocation();
  const data = location.state || {};
  const { totals, topPlayed, topSkipped } = computeStats();
  const trend = useMemo(()=>moodTrendData(7), []);
  return (
    <div className="grid md:grid-cols-2 gap-6">
      <div className="rounded-2xl border bg-white p-6">
        <h2 className="text-xl font-semibold">Recent mood check-ins</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {data.mood ? (
            <li className="flex items-center justify-between"><span>Just now</span><span className="font-medium">{MOODS.find(m=>m.id===data.mood)?.label}</span></li>
          ) : (
            <li className="text-sm text-gray-600">No new check-ins from this session.</li>
          )}
        </ul>
        <div className="mt-4 text-sm text-gray-700">Totals → Plays: {totals.play}, Pauses: {totals.pause}, Skips: {totals.skip}</div>
      </div>
      <div className="rounded-2xl border bg-white p-6">
        <h2 className="text-xl font-semibold">Top songs</h2>
        <div className="grid md:grid-cols-2 gap-4 text-sm">
          <div>
            <h3 className="font-medium">Most Played</h3>
            <ul className="mt-2 list-disc pl-5">{topPlayed.length? topPlayed.map(([uri,s])=> <li key={uri}>{s.title} — {s.play} plays</li>) : <li>—</li>}</ul>
          </div>
          <div>
            <h3 className="font-medium">Most Skipped</h3>
            <ul className="mt-2 list-disc pl-5">{topSkipped.length? topSkipped.map(([uri,s])=> <li key={uri}>{s.title} — {s.skip} skips</li>) : <li>—</li>}</ul>
          </div>
        </div>
      </div>
      <div className="md:col-span-2 rounded-2xl border bg-white p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold mb-3">7-day Mood Trend</h2>
          <button className="text-sm rounded-xl border px-3 py-1.5" onClick={exportCSV}>Export CSV</button>
        </div>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={trend} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="date" tick={{ fontSize: 12 }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
              <Tooltip />
              <Line type="monotone" dataKey="total" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

function History(){
  const { events } = computeStats();
  function clear(){ if(confirm('Clear local history?')){ clearEvents(); window.location.reload(); } }
  return (
    <div className="rounded-2xl border bg-white p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold">History (local)</h2>
        <div className="flex gap-2">
          <button className="text-sm rounded-xl border px-3 py-1.5" onClick={exportCSV}>Export CSV</button>
          <button className="text-sm rounded-xl border px-3 py-1.5" onClick={clear}>Clear</button>
        </div>
      </div>
      <div className="mt-4 overflow-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left border-b"><th className="py-2">Time</th><th>Type</th><th>Song</th><th>Mood</th><th>Extra</th></tr>
          </thead>
          <tbody>
            {events.slice().reverse().map((e,i)=> (
              <tr key={i} className="border-b">
                <td className="py-2 text-gray-600">{new Date(e.ts).toLocaleString()}</td>
                <td className="capitalize">{e.type}</td>
                <td>{e.title||e.uri||'—'}</td>
                <td>{e.mood||'—'}</td>
                <td className="text-xs text-gray-500">{e.extra||'—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!events.length && <p className="text-sm text-gray-600 mt-4">No events yet. Play or log a mood to see history.</p>}
    </div>
  );
}

function Settings(){
  const [settings, setSettings] = useState(()=> loadLS(LS_SETTINGS_KEY, { goal:"calm", defaultMinutes:15, onboardingSeen:true }));
  function save(){ saveLS(LS_SETTINGS_KEY, settings); alert("Saved!"); }
  return (
    <div className="rounded-2xl border bg-white p-6">
      <h2 className="text-xl font-semibold">Settings</h2>
      <div className="grid md:grid-cols-2 gap-4 mt-4">
        <div className="border rounded-xl p-4">
          <h3 className="font-medium">Goals</h3>
          <label className="text-sm text-gray-600">Primary goal</label>
          <select className="border rounded-lg px-3 py-2 mt-1" value={settings.goal} onChange={e=>setSettings(s=>({...s, goal:e.target.value}))}>
            <option value="calm">Calm</option>
            <option value="focus">Focus</option>
            <option value="energized">Energize</option>
          </select>
          <label className="text-sm text-gray-600 mt-3 block">Default session length (minutes)</label>
          <input type="number" min={5} max={120} className="border rounded-lg px-3 py-2 mt-1 w-32" value={settings.defaultMinutes} onChange={e=>setSettings(s=>({...s, defaultMinutes:Number(e.target.value)}))} />
          <div className="mt-4"><button className="rounded-xl border px-3 py-1.5" onClick={save}>Save</button></div>
        </div>
        <div className="border rounded-xl p-4">
          <h3 className="font-medium">Playback</h3>
          <p className="text-sm text-gray-600">Streaming uses the Audius discovery API. If playback fails, search again to get another host.</p>
        </div>
      </div>
      <p className="text-xs text-gray-500 mt-4">All data is local to this browser.</p>
    </div>
  );
}

function Callback(){
  // Not used here, but kept to avoid router 404s if someone navigates to /callback
  return (
    <div className="rounded-2xl border bg-white p-6">
      <h2 className="text-xl font-semibold">Audius Mode</h2>
      <p className="text-sm text-gray-600">No authentication required.</p>
    </div>
  );
}

// ===================== APP =====================
export default function App(){
  return (
    <BrowserRouter>
      <ToastProvider>
        <PlayerProvider>
          <Shell>
            <Routes>
              <Route path="/" element={<Home/>} />
              <Route path="/songs" element={<Songs/>} />
              <Route path="/recommend" element={<Recommend/>} />
              <Route path="/mood" element={<Mood/>} />
              <Route path="/insights" element={<Insights/>} />
              <Route path="/history" element={<History/>} />
              <Route path="/playlist" element={<Playlist/>} />
              <Route path="/settings" element={<Settings/>} />
              <Route path="/callback" element={<Callback/>} />
            </Routes>
          </Shell>
        </PlayerProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}

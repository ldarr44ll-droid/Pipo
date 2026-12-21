// Pipo y la Corona de Cristal — Multijugador en línea
// Servidor Node sin dependencias: HTTP + Server-Sent Events + POST.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const DATA = path.join(__dirname, 'data.json');

let leaderboard = [];
try { leaderboard = JSON.parse(fs.readFileSync(DATA, 'utf8')).leaderboard || []; } catch (e) {}
function save() { try { fs.writeFileSync(DATA, JSON.stringify({ leaderboard })); } catch (e) {} }

const rooms = new Map(); // code -> {code, mode, level, players:Map, clients:Set, startedAt, host}
function code6() { let c; do { c = crypto.randomBytes(3).toString('hex').toUpperCase(); } while (rooms.has(c)); return c; }
function roomView(r) {
  return { code: r.code, mode: r.mode, level: r.level, startedAt: r.startedAt, host: r.host,
    players: [...r.players.values()].map(p => ({ id: p.id, name: p.name, x: p.x, y: p.y, dir: p.dir, anim: p.anim, coins: p.coins, finished: p.finished, time: p.time })) };
}
function broadcast(r, obj) { const s = 'data: ' + JSON.stringify(obj) + '\n\n'; for (const res of r.clients) { try { res.write(s); } catch (e) {} } }
function cleanRooms() { const now = Date.now(); for (const [c, r] of rooms) if (now - r.touched > 30 * 60 * 1000) rooms.delete(c); }
setInterval(cleanRooms, 60000);

function body(req) { return new Promise(ok => { let d = ''; req.on('data', c => { d += c; if (d.length > 1e5) req.destroy(); }); req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch (e) { ok({}); } }); }); }
function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/' ) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(CLIENT); }
  if (u.pathname === '/api/leaderboard') return json(res, 200, { leaderboard: leaderboard.slice(0, 50) });
  if (u.pathname === '/api/events') {
    const r = rooms.get((u.searchParams.get('room') || '').toUpperCase());
    if (!r) return json(res, 404, { error: 'Sala no encontrada' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('data: ' + JSON.stringify({ type: 'room', room: roomView(r) }) + '\n\n');
    r.clients.add(res); r.touched = Date.now();
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 25000);
    req.on('close', () => { clearInterval(ping); r.clients.delete(res); });
    return;
  }
  if (req.method === 'POST') {
    const b = await body(req);
    if (u.pathname === '/api/join') {
      const name = String(b.name || 'Jugador').slice(0, 16) || 'Jugador';
      const mode = b.mode === 'coop' ? 'coop' : 'race';
      const level = Math.min(50, Math.max(1, parseInt(b.level) || 1));
      let r = null;
      if (b.room) {
        r = rooms.get(String(b.room).toUpperCase());
        if (!r) return json(res, 404, { error: 'Esa sala no existe. Revisa el código.' });
        if (r.players.size >= 2) return json(res, 409, { error: 'La sala ya está llena (2 jugadores).' });
      } else if (b.matchmake) {
        for (const cand of rooms.values()) if (cand.mode === mode && cand.level === level && cand.players.size === 1 && !cand.startedAt && !cand.private) { r = cand; break; }
        if (!r) { r = { code: code6(), mode, level, players: new Map(), clients: new Set(), startedAt: 0, host: null, private: false, touched: Date.now() }; rooms.set(r.code, r); }
      } else {
        r = { code: code6(), mode, level, players: new Map(), clients: new Set(), startedAt: 0, host: null, private: true, touched: Date.now() };
        rooms.set(r.code, r);
      }
      const id = crypto.randomBytes(6).toString('hex');
      const p = { id, name, x: 60, y: 300, dir: 1, anim: 'idle', coins: 0, finished: false, time: 0 };
      r.players.set(id, p); if (!r.host) r.host = id; r.touched = Date.now();
      broadcast(r, { type: 'room', room: roomView(r) });
      return json(res, 200, { room: roomView(r), playerId: id });
    }
    const r = rooms.get(String(b.room || '').toUpperCase());
    if (!r || !r.players.has(b.id)) return json(res, 404, { error: 'Sala o jugador no encontrado' });
    const p = r.players.get(b.id); r.touched = Date.now();
    if (u.pathname === '/api/start') {
      if (r.players.size < 2) return json(res, 409, { error: 'Falta el otro jugador' });
      r.level = Math.min(50, Math.max(1, parseInt(b.level) || r.level));
      r.startedAt = Date.now() + 3000;
      for (const pl of r.players.values()) { pl.finished = false; pl.coins = 0; pl.time = 0; pl.x = 60; }
      broadcast(r, { type: 'start', room: roomView(r) });
      return json(res, 200, { room: roomView(r) });
    }
    if (u.pathname === '/api/state') {
      p.x = +b.x || 0; p.y = +b.y || 0; p.dir = b.dir < 0 ? -1 : 1;
      p.anim = String(b.anim || 'idle').slice(0, 12); p.coins = Math.max(0, parseInt(b.coins) || 0);
      broadcast(r, { type: 'state', player: { id: p.id, name: p.name, x: p.x, y: p.y, dir: p.dir, anim: p.anim, coins: p.coins, finished: p.finished } });
      return json(res, 200, { ok: true });
    }
    if (u.pathname === '/api/finish') {
      p.finished = true; p.time = Math.max(0, +b.time || 0); p.coins = Math.max(0, parseInt(b.coins) || 0);
      const entry = { name: p.name, mode: r.mode, level: r.level, time: Math.round(p.time * 10) / 10, coins: p.coins, date: new Date().toISOString().slice(0, 10) };
      leaderboard.push(entry);
      leaderboard.sort((a, z) => z.level - a.level || a.time - z.time || z.coins - a.coins);
      leaderboard = leaderboard.slice(0, 200); save();
      broadcast(r, { type: 'finish', playerId: p.id, name: p.name, time: p.time, room: roomView(r) });
      return json(res, 200, { ok: true, leaderboard: leaderboard.slice(0, 50) });
    }
    if (u.pathname === '/api/leave') {
      r.players.delete(b.id); broadcast(r, { type: 'room', room: roomView(r) });
      if (!r.players.size) rooms.delete(r.code);
      return json(res, 200, { ok: true });
    }
  }
  json(res, 404, { error: 'No encontrado' });
});
server.listen(PORT, () => console.log('Pipo multijugador en puerto ' + PORT));

const CLIENT = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Pipo y la Corona de Cristal — Multijugador</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#123a7a;color:#fff;text-align:center}
h1{font-size:22px;margin:10px}button{background:#ffb020;border:0;border-radius:14px;padding:14px 18px;font-size:17px;font-weight:700;margin:5px;color:#442c00}
button.alt{background:#2f6fd0;color:#fff}input,select{padding:12px;border-radius:12px;border:0;font-size:17px;margin:5px;max-width:90%}
#cv{background:#79c7f2;width:100%;max-width:960px;height:auto;display:block;margin:0 auto;border-radius:8px;touch-action:none}
.touch{display:flex;justify-content:space-between;max-width:960px;margin:6px auto;padding:0 8px}
.touch button{width:76px;height:76px;border-radius:50%;font-size:15px;background:rgba(255,255,255,.25);color:#fff;touch-action:none;user-select:none;-webkit-user-select:none}
#jump{background:#ffb020;color:#442c00}.card{background:rgba(255,255,255,.12);border-radius:16px;padding:14px;margin:10px auto;max-width:640px}
table{margin:0 auto;border-collapse:collapse}td,th{padding:5px 10px;border-bottom:1px solid rgba(255,255,255,.25)}
#hud{font-weight:700;margin:6px}.small{opacity:.85;font-size:14px}
</style></head><body>
<h1>🦊 Pipo y la Corona de Cristal</h1>
<div id="menu" class="card">
 <div><input id="name" placeholder="Tu nombre" maxlength="16"></div>
 <div><label>Nivel <select id="level"></select></label></div>
 <button onclick="playSolo()">▶ Un jugador</button><br>
 <button onclick="joinGame('race',true)">🏁 Carrera: buscar rival</button>
 <button onclick="joinGame('coop',true)">🤝 Cooperativo: buscar compañero</button><br>
 <button class="alt" onclick="joinGame('race',false)">Crear sala de carrera</button>
 <button class="alt" onclick="joinGame('coop',false)">Crear sala cooperativa</button><br>
 <input id="code" placeholder="Código de sala" maxlength="6" style="text-transform:uppercase">
 <button class="alt" onclick="joinByCode()">Unirme con código</button><br>
 <button class="alt" onclick="showBoard()">🏆 Tabla de posiciones</button>
 <p class="small">En carrera gana quien llegue primero a la bandera. En cooperativo, los dos deben llegar a la bandera.</p>
</div>
<div id="lobby" class="card" style="display:none"></div>
<div id="board" class="card" style="display:none"></div>
<div id="hud"></div>
<canvas id="cv" width="960" height="420" style="display:none"></canvas>
<div class="touch" id="touch" style="display:none">
 <div><button id="bl">◀ IZQ</button><button id="br">DER ▶</button></div>
 <div><button id="jump">SALTAR</button></div>
</div>
<button id="back" class="alt" style="display:none" onclick="location.reload()">⬅ Salir al menú</button>
<script>
const $=id=>document.getElementById(id);
const lvlSel=$('level');for(let i=1;i<=50;i++){const o=document.createElement('option');o.value=i;o.textContent=i+' — '+theme(i);lvlSel.appendChild(o)}
function theme(n){return ['Pradera Verde','Cueva Brillante','Castillo','Desierto','Nieve y Aurora','Cielo','Volcán','Playa','Bosque Otoñal','Valle de la Luna','Reino de Cristal'][Math.min(10,Math.floor((n-1)/5))]}
let mode='solo',room=null,myId=null,rival=null,es=null,running=false,startAt=0,finished=false,myTime=0;
const keys={};addEventListener('keydown',e=>keys[e.key]=1);addEventListener('keyup',e=>keys[e.key]=0);
function hold(id,k){const el=$(id);const on=e=>{e.preventDefault();keys[k]=1},off=e=>{e.preventDefault();keys[k]=0};
 el.addEventListener('pointerdown',on);el.addEventListener('pointerup',off);el.addEventListener('pointercancel',off);el.addEventListener('pointerleave',off)}
hold('bl','L');hold('br','R');hold('jump','J');
// Nivel determinista por número: mismo nivel para ambos jugadores
function rng(seed){let s=seed*9973+7;return()=>{s=(s*1103515245+12345)%2147483648;return s/2147483648}}
let L=null;
function makeLevel(n){const r=rng(n),len=2600+n*60,ground=[],coins=[],enemies=[],plats=[];
 let x=0;while(x<len){const w=260+r()*340;ground.push({x,w});x+=w+(n>3?70+r()*70:0)}
 for(let i=0;i<14+n;i++)coins.push({x:180+r()*(len-300),y:250-r()*130,taken:false});
 for(let i=0;i<4+Math.floor(n/3);i++)enemies.push({x:420+r()*(len-700),y:330,dir:1,min:0,max:0});
 enemies.forEach(e=>{e.min=e.x-90;e.max=e.x+90});
 for(let i=0;i<8;i++)plats.push({x:300+i*(len-600)/8+r()*80,y:270-r()*90,w:110});
 return{len,ground,coins,enemies,plats,flag:len-140}}
const P={x:60,y:300,vx:0,vy:0,dir:1,coins:0,lives:3,onGround:false};
function resetPlayer(){P.x=60;P.y=300;P.vx=0;P.vy=0;P.coins=0;P.lives=3;finished=false}
async function api(path,obj){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(obj)});const d=await r.json();if(!r.ok)throw new Error(d.error||'Error');return d}
function myName(){return($('name').value.trim()||'Jugador').slice(0,16)}
function playSolo(){mode='solo';startLevel(+lvlSel.value,Date.now())}
async function joinGame(m,matchmake){try{mode=m;const d=await api('/api/join',{name:myName(),mode:m,level:+lvlSel.value,matchmake});
 room=d.room;myId=d.playerId;connect();showLobby()}catch(e){alert(e.message)}}
async function joinByCode(){const c=$('code').value.trim().toUpperCase();if(!c)return alert('Escribe el código');
 try{const d=await api('/api/join',{name:myName(),room:c});room=d.room;myId=d.playerId;mode=room.mode;connect();showLobby()}catch(e){alert(e.message)}}
function connect(){if(es)es.close();es=new EventSource('/api/events?room='+room.code);
 es.onmessage=ev=>{const d=JSON.parse(ev.data);
  if(d.type==='room'){room=d.room;showLobby()}
  if(d.type==='state'&&d.player.id!==myId)rival=d.player;
  if(d.type==='start'){room=d.room;startLevel(room.level,room.startedAt)}
  if(d.type==='finish'){room=d.room;if(d.playerId!==myId)$('hud').textContent='🏁 '+d.name+' llegó en '+d.time.toFixed(1)+' s';
   if(mode==='coop'&&room.players.every(p=>p.finished))$('hud').textContent='🎉 ¡Los dos llegaron! Cooperativo completado.'}} }
function showLobby(){if(running)return;$('menu').style.display='none';$('lobby').style.display='block';
 const names=room.players.map(p=>p.name).join('  vs  ');
 $('lobby').innerHTML='<h2>'+(mode==='race'?'🏁 Carrera':'🤝 Cooperativo')+' — Nivel '+room.level+'</h2>'+
 '<p>Código de sala para invitar: <b style="font-size:26px">'+room.code+'</b></p><p>Jugadores: '+names+'</p>'+
 (room.players.length<2?'<p>Esperando al otro jugador… comparte el código.</p>':'<button onclick="startMatch()">▶ Empezar</button>')+
 '<br><button class="alt" onclick="location.reload()">Cancelar</button>'}
async function startMatch(){try{await api('/api/start',{room:room.code,id:myId,level:+lvlSel.value})}catch(e){alert(e.message)}}
function startLevel(n,at){L=makeLevel(n);resetPlayer();rival=null;running=true;startAt=at;
 $('menu').style.display='none';$('lobby').style.display='none';$('board').style.display='none';
 $('cv').style.display='block';$('touch').style.display='flex';$('back').style.display='inline-block';
 requestAnimationFrame(loop)}
let lastSend=0;
function loop(t){if(!running)return;step();draw();
 if(mode!=='solo'&&t-lastSend>90){lastSend=t;api('/api/state',{room:room.code,id:myId,x:P.x,y:P.y,dir:P.dir,anim:Math.abs(P.vx)>.3?'run':'idle',coins:P.coins}).catch(()=>{})}
 requestAnimationFrame(loop)}
function step(){const now=Date.now();if(now<startAt){$('hud').textContent='Empieza en '+Math.ceil((startAt-now)/1000)+'…';return}
 const left=keys.L||keys.ArrowLeft||keys.a,right=keys.R||keys.ArrowRight||keys.d,jump=keys.J||keys[' ']||keys.ArrowUp||keys.w;
 P.vx=left?-3.4:right?3.4:0;if(P.vx)P.dir=Math.sign(P.vx);
 if(jump&&P.onGround){P.vy=-12.5;P.onGround=false}
 P.vy+=0.55;P.x+=P.vx;P.y+=P.vy;P.onGround=false;
 const gy=360;
 for(const g of L.ground)if(P.x>g.x-14&&P.x<g.x+g.w&&P.y>=gy-34&&P.vy>=0){P.y=gy-34;P.vy=0;P.onGround=true}
 for(const pl of L.plats)if(P.x>pl.x&&P.x<pl.x+pl.w&&P.y+34>=pl.y&&P.y+34<=pl.y+18&&P.vy>=0){P.y=pl.y-34;P.vy=0;P.onGround=true}
 if(P.y>460){P.lives--;P.x=Math.max(60,P.x-220);P.y=260;P.vy=0;if(P.lives<=0){P.lives=3;P.x=60}}
 for(const c of L.coins)if(!c.taken&&Math.abs(c.x-P.x)<26&&Math.abs(c.y-P.y)<40){c.taken=true;P.coins++}
 for(const e of L.enemies){e.x+=e.dir*1.1;if(e.x<e.min||e.x>e.max)e.dir*=-1;
  if(Math.abs(e.x-P.x)<28&&Math.abs(e.y-P.y)<34){if(P.vy>2){e.x=-9999;P.vy=-8}else{P.lives--;P.x=Math.max(60,P.x-160);if(P.lives<=0){P.lives=3;P.x=60}}}}
 const secs=(now-startAt)/1000;
 $('hud').textContent=(mode==='race'?'🏁 Carrera':mode==='coop'?'🤝 Cooperativo':'Nivel '+lvlSel.value)+' · ⏱ '+secs.toFixed(1)+' s · 🪙 '+P.coins+' · ❤ '+P.lives+(rival?' · Rival: '+rival.name+' 🪙 '+rival.coins:'');
 if(!finished&&P.x>=L.flag){finished=true;myTime=secs;
  if(mode==='solo')$('hud').textContent='🎉 ¡Nivel completado en '+secs.toFixed(1)+' s! Monedas: '+P.coins;
  else{api('/api/finish',{room:room.code,id:myId,time:secs,coins:P.coins}).then(()=>showBoard(true)).catch(()=>{});
   $('hud').textContent=mode==='coop'?'✅ Llegaste. Esperando a tu compañero…':'🏁 ¡Llegaste en '+secs.toFixed(1)+' s!'}}}
function fox(ctx,x,y,dir,color,name){ctx.save();ctx.translate(x,y);ctx.scale(dir,1);
 ctx.fillStyle=color;ctx.beginPath();ctx.ellipse(0,14,17,13,0,0,7);ctx.fill();
 ctx.beginPath();ctx.arc(13,0,12,0,7);ctx.fill();
 ctx.beginPath();ctx.moveTo(4,-9);ctx.lineTo(8,-24);ctx.lineTo(14,-10);ctx.fill();
 ctx.fillStyle='#fff';ctx.beginPath();ctx.ellipse(20,4,7,5,0,0,7);ctx.fill();
 ctx.fillStyle='#222';ctx.fillRect(14,-3,3,3);
 ctx.fillStyle=color;ctx.beginPath();ctx.ellipse(-20,12,13,6,-.6,0,7);ctx.fill();ctx.restore();
 if(name){ctx.fillStyle='#fff';ctx.font='bold 14px system-ui';ctx.textAlign='center';ctx.fillText(name,x,y-32)}}
function draw(){const cv=$('cv'),ctx=cv.getContext('2d');const cam=Math.max(0,Math.min(L.len-960,P.x-320));
 const skies=['#79c7f2','#3a3f66','#f2a65a','#f7d08a','#bfe3ff','#aee7ff','#5a2a2a','#8fe3f0','#f0b27a','#2a2a55','#c9f2ff'];
 ctx.fillStyle=skies[Math.min(10,Math.floor((+lvlSel.value-1)/5))];ctx.fillRect(0,0,960,420);
 ctx.fillStyle='rgba(255,255,255,.85)';for(let i=0;i<6;i++){const cx=((i*260-cam*.3)%1100+1100)%1100-70;ctx.beginPath();ctx.ellipse(cx,60+(i%3)*26,52,18,0,0,7);ctx.fill()}
 ctx.fillStyle='#58b368';for(const g of L.ground)ctx.fillRect(g.x-cam,360,g.w,60);
 ctx.fillStyle='#8a5a33';for(const g of L.ground)ctx.fillRect(g.x-cam,388,g.w,32);
 ctx.fillStyle='#c98a4b';for(const pl of L.plats)ctx.fillRect(pl.x-cam,pl.y,pl.w,14);
 ctx.fillStyle='#ffd23f';for(const c of L.coins)if(!c.taken){ctx.beginPath();ctx.arc(c.x-cam,c.y,9,0,7);ctx.fill()}
 ctx.fillStyle='#7b4bd6';for(const e of L.enemies)if(e.x>-100){ctx.beginPath();ctx.ellipse(e.x-cam,346,16,14,0,0,7);ctx.fill()}
 ctx.fillStyle='#fff';ctx.fillRect(L.flag-cam,262,5,98);ctx.fillStyle='#e63946';
 ctx.beginPath();ctx.moveTo(L.flag-cam+5,262);ctx.lineTo(L.flag-cam+48,276);ctx.lineTo(L.flag-cam+5,290);ctx.fill();
 if(rival)fox(ctx,rival.x-cam,rival.y,rival.dir,'#4b8bd6',rival.name);
 fox(ctx,P.x-cam,P.y,P.dir,'#e8762c',myName());
 if(Date.now()<startAt){ctx.fillStyle='rgba(0,0,0,.35)';ctx.fillRect(0,0,960,420);
  ctx.fillStyle='#fff';ctx.font='bold 64px system-ui';ctx.textAlign='center';
  ctx.fillText(Math.ceil((startAt-Date.now())/1000),480,220)}}
async function showBoard(keep){const r=await fetch('/api/leaderboard');const d=await r.json();
 $('board').style.display='block';if(!keep)$('menu').style.display='none';
 let h='<h2>🏆 Tabla de posiciones en línea</h2>';
 if(!d.leaderboard.length)h+='<p>Todavía no hay resultados. ¡Sé el primero!</p>';
 else{h+='<table><tr><th>#</th><th>Jugador</th><th>Modo</th><th>Nivel</th><th>Tiempo</th><th>Monedas</th></tr>';
  d.leaderboard.forEach((e,i)=>{h+='<tr><td>'+(i+1)+'</td><td>'+e.name.replace(/</g,'&lt;')+'</td><td>'+(e.mode==='race'?'Carrera':'Coop')+'</td><td>'+e.level+'</td><td>'+e.time+' s</td><td>'+e.coins+'</td></tr>'});
  h+='</table>'}
 h+='<br><button class="alt" onclick="location.reload()">Volver</button>';$('board').innerHTML=h}
</script></body></html>`;

// Qubix server: REST + Socket.IO + Bot API ala Telegram
const express=require('express'),http=require('http'),path=require('path'),fs=require('fs'),crypto=require('crypto');
const {Server}=require('socket.io');
const app=express(),srv=http.createServer(app),io=new Server(srv,{maxHttpBufferSize:25e6,cors:{origin:'*'}});
const DATA=process.env.DATA_DIR||path.join(__dirname,'data');
fs.mkdirSync(path.join(DATA,'uploads'),{recursive:true});
const DBF=path.join(DATA,'db.json');
let db={users:{},chats:{},stories:[],stickers:[],seq:{}};
try{Object.assign(db,JSON.parse(fs.readFileSync(DBF,'utf8')))}catch{}
let tm;const save=()=>{clearTimeout(tm);tm=setTimeout(()=>fs.writeFile(DBF,JSON.stringify(db),()=>{}),500)};
const rid=()=>crypto.randomBytes(8).toString('hex');
const hp=(p,s)=>crypto.scryptSync(String(p),s,32).toString('hex');
const byToken={};for(const u of Object.values(db.users))if(u.token)byToken[u.token]=u;
const online=new Map();
const isOn=i=>(online.get(i)?.size||0)>0;
const pub=u=>u&&{id:u.id,username:u.username,name:u.name,bio:u.bio||'',photo:u.photo||'',isBot:!!u.isBot,online:isOn(u.id)||!!u.isBot,last:u.last||0,country:u.country||''};
const meView=u=>Object.assign(pub(u),{lang:u.lang||'',country:u.country||'',blocked:u.blocked||[]});
const emitTo=(i,ev,d)=>online.get(i)?.forEach(s=>io.to(s).emit(ev,d));
const vis=(c,uid)=>c.messages.filter(m=>!m.hidden.includes(uid));
const label=m=>m.type==='text'?m.text:'['+m.type+']'+(m.text?' '+m.text:'');
function view(c,uid){
  const mem=c.members.map(i=>pub(db.users[i])).filter(Boolean);
  let title=c.title,photo=c.photo||'';
  if(c.type==='private'){const o=mem.find(x=>x.id!==uid)||mem[0];title=o.name;photo=o.photo}
  const v=vis(c,uid),l=v[v.length-1];
  return{id:c.id,type:c.type,title,photo,handle:c.handle||'',owner:c.owner,members:mem,
    last:l&&{text:label(l).slice(0,80),from:l.from,ts:l.ts,type:l.type},
    unread:v.filter(m=>m.from!==uid&&!m.read.includes(uid)).length};
}
app.use(express.json({limit:'30mb'}));
app.use('/uploads',express.static(path.join(DATA,'uploads'),{maxAge:'7d'}));
app.use(express.static(path.join(__dirname,'public')));
const auth=(req,res,next)=>{const u=byToken[(req.headers.authorization||'').slice(7)];if(!u)return res.status(401).json({error:'auth'});req.u=u;next()};
const bad=(res,m,c=400)=>res.status(c).json({error:m});

// ---------- akun ----------
app.post('/api/register',(req,res)=>{
  const{name,username,password}=req.body||{};const un=String(username||'').toLowerCase();
  if(!/^[a-z0-9_]{4,24}$/.test(un))return bad(res,'Username 4-24 karakter (huruf, angka, _)');
  if(String(password||'').length<6)return bad(res,'Password minimal 6 karakter');
  if(Object.values(db.users).some(u=>u.username===un))return bad(res,'Username sudah dipakai',409);
  const salt=rid(),u={id:rid(),username:un,name:String(name||un).slice(0,40),salt,pass:hp(password,salt),token:rid()+rid(),blocked:[],ts:Date.now()};
  db.users[u.id]=u;byToken[u.token]=u;save();res.json({token:u.token,me:meView(u)});
});
app.post('/api/login',(req,res)=>{
  const{username,password}=req.body||{};
  const u=Object.values(db.users).find(x=>!x.isBot&&x.username===String(username||'').toLowerCase());
  if(!u||hp(password,u.salt)!==u.pass)return bad(res,'Username atau password salah',401);
  res.json({token:u.token,me:meView(u)});
});
app.get('/api/me',auth,(req,res)=>res.json(meView(req.u)));
app.put('/api/me',auth,(req,res)=>{
  for(const k of['name','bio','photo','country','lang'])if(typeof req.body[k]==='string')req.u[k]=req.body[k].slice(0,k==='bio'?200:300);
  save();res.json(meView(req.u));
});
app.get('/api/search',auth,(req,res)=>{
  const q=String(req.query.q||'').toLowerCase().replace(/^@/,'');if(!q)return res.json({users:[],chats:[]});
  const users=Object.values(db.users).filter(u=>u.id!==req.u.id&&(u.username.includes(q)||u.name.toLowerCase().includes(q))).slice(0,30).map(pub);
  const chats=Object.values(db.chats).filter(c=>c.handle&&(c.handle.includes(q)||(c.title||'').toLowerCase().includes(q))).slice(0,20).map(c=>({id:c.id,type:c.type,title:c.title,handle:c.handle,photo:c.photo||'',joined:c.members.includes(req.u.id)}));
  res.json({users,chats});
});
app.post('/api/block',auth,(req,res)=>{
  const{userId,on}=req.body||{};const b=new Set(req.u.blocked||[]);on?b.add(userId):b.delete(userId);req.u.blocked=[...b];save();res.json({blocked:req.u.blocked});
});

// ---------- chat ----------
app.get('/api/chats',auth,(req,res)=>{
  res.json(Object.values(db.chats).filter(c=>c.members.includes(req.u.id)).map(c=>view(c,req.u.id)).sort((a,b)=>(b.last?.ts||0)-(a.last?.ts||0)));
});
app.post('/api/chats/private',auth,(req,res)=>{
  const o=db.users[req.body?.userId];if(!o)return bad(res,'User tidak ada',404);
  let c=Object.values(db.chats).find(x=>x.type==='private'&&x.members.includes(o.id)&&x.members.includes(req.u.id));
  if(!c){c={id:rid(),type:'private',members:[req.u.id,o.id],messages:[],ts:Date.now()};db.chats[c.id]=c;save()}
  res.json(view(c,req.u.id));
});
app.post('/api/chats',auth,(req,res)=>{
  const{type,title,handle,usernames}=req.body||{};
  if(!['group','channel'].includes(type)||!String(title||'').trim())return bad(res,'Data tidak lengkap');
  const h=String(handle||'').toLowerCase().replace(/[^a-z0-9_]/g,'');
  if(h&&Object.values(db.chats).some(c=>c.handle===h))return bad(res,'Handle sudah dipakai',409);
  const mem=new Set([req.u.id]);
  for(const n of String(usernames||'').split(/[ ,]+/)){const u=Object.values(db.users).find(x=>x.username===n.replace('@','').toLowerCase());if(u)mem.add(u.id)}
  const c={id:rid(),type,title:String(title).slice(0,60),handle:h,owner:req.u.id,members:[...mem],messages:[],ts:Date.now()};
  db.chats[c.id]=c;save();
  for(const m of c.members)emitTo(m,'msg',{chatId:c.id,msg:sys(c,'dibuat'),chat:view(c,m)});
  res.json(view(c,req.u.id));
});
function sys(c,t){const m={id:rid(),from:c.owner,type:'text',text:t==='dibuat'?'✦ '+c.title:t,ts:Date.now(),delivered:[],read:[],hidden:[]};c.messages.push(m);return m}
app.post('/api/chats/:id/join',auth,(req,res)=>{
  const c=db.chats[req.params.id];if(!c||!c.handle)return bad(res,'Tidak ditemukan',404);
  if(!c.members.includes(req.u.id)){c.members.push(req.u.id);save()}res.json(view(c,req.u.id));
});
app.get('/api/chats/:id/messages',auth,(req,res)=>{
  const c=db.chats[req.params.id];if(!c||!c.members.includes(req.u.id))return bad(res,'Tidak boleh',403);
  res.json(vis(c,req.u.id).slice(-300));
});
function send(c,from,p){
  const m={id:rid(),from,type:p.type||'text',text:String(p.text||'').slice(0,8000),media:p.media,audio:p.audio,replyTo:p.replyTo,buttons:p.buttons,ts:Date.now(),delivered:[],read:[],hidden:[]};
  if(c.type==='private'){const o=c.members.find(x=>x!==from);if(db.users[o]?.blocked?.includes(from))m.hidden.push(o)}
  c.messages.push(m);
  for(const uid of c.members){
    if(uid===from||m.hidden.includes(uid))continue;
    const u=db.users[uid];
    if(u?.isBot){m.delivered.push(uid);m.read.push(uid);botUpdate(u,c,m);continue}
    if(isOn(uid)){m.delivered.push(uid);emitTo(uid,'msg',{chatId:c.id,msg:m,chat:view(c,uid)})}
  }
  emitTo(from,'msg',{chatId:c.id,msg:m,chat:view(c,from)});save();return m;
}
function canPost(c,uid){return c.members.includes(uid)&&(c.type!=='channel'||c.owner===uid)}
function markDelivered(uid){
  const by={};
  for(const c of Object.values(db.chats)){if(!c.members.includes(uid))continue;
    for(const m of c.messages)if(m.from!==uid&&!m.hidden.includes(uid)&&!m.delivered.includes(uid)){m.delivered.push(uid);(by[m.from+'|'+c.id]=by[m.from+'|'+c.id]||[]).push(m.id)}}
  for(const k in by){const[f,cid]=k.split('|');emitTo(f,'status',{chatId:cid,ids:by[k],kind:'delivered',userId:uid})}
  save();
}
function markRead(uid,c){
  const ids=[];const bySender={};
  for(const m of c.messages)if(m.from!==uid&&!m.hidden.includes(uid)&&!m.read.includes(uid)){m.read.push(uid);if(!m.delivered.includes(uid))m.delivered.push(uid);(bySender[m.from]=bySender[m.from]||[]).push(m.id)}
  for(const f in bySender)emitTo(f,'status',{chatId:c.id,ids:bySender[f],kind:'read',userId:uid});
  save();
}

// ---------- upload, story, sticker ----------
const EXT={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','audio/webm':'webm','audio/mpeg':'mp3','audio/ogg':'ogg','audio/mp4':'m4a','audio/wav':'wav','audio/x-m4a':'m4a','audio/aac':'aac'};
app.post('/api/upload',auth,(req,res)=>{
  const m=/^data:([^;,]+)[^,]*;base64,(.*)$/s.exec(req.body?.data||'');if(!m)return bad(res,'Format salah');
  const ext=EXT[m[1]];if(!ext)return bad(res,'Tipe file tidak didukung');
  const f=rid()+'.'+ext;fs.writeFileSync(path.join(DATA,'uploads',f),Buffer.from(m[2],'base64'));res.json({url:'/uploads/'+f});
});
app.post('/api/stories',auth,(req,res)=>{
  const{url,type,caption}=req.body||{};if(!url)return bad(res,'Kosong');
  db.stories.push({id:rid(),user:req.u.id,url,type:type==='video'?'video':'photo',caption:String(caption||'').slice(0,200),ts:Date.now()});save();res.json({ok:true});
});
app.get('/api/stories',auth,(req,res)=>{
  const lim=Date.now()-864e5;db.stories=db.stories.filter(s=>s.ts>lim);const g={};
  for(const s of db.stories)(g[s.user]=g[s.user]||[]).push(s);
  res.json(Object.entries(g).map(([u,items])=>({user:pub(db.users[u]),items})).filter(x=>x.user));
});
app.post('/api/stickers',auth,(req,res)=>{
  const{image,audio}=req.body||{};if(!image)return bad(res,'Gambar wajib');
  db.stickers.push({id:rid(),owner:req.u.id,image,audio:audio||'',ts:Date.now()});save();res.json({ok:true});
});
app.get('/api/stickers',auth,(req,res)=>{
  const all=db.stickers.slice(-150).reverse();res.json([...all.filter(s=>s.owner===req.u.id),...all.filter(s=>s.owner!==req.u.id)]);
});

// ---------- bot ----------
app.get('/api/bots',auth,(req,res)=>res.json(Object.values(db.users).filter(u=>u.isBot&&u.owner===req.u.id).map(u=>({...pub(u),token:u.btoken}))));
app.post('/api/bots',auth,(req,res)=>{
  const un=String(req.body?.username||'').toLowerCase();
  if(!/^[a-z0-9_]{4,24}$/.test(un))return bad(res,'Username bot 4-24 karakter');
  if(Object.values(db.users).some(u=>u.username===un))return bad(res,'Username sudah dipakai',409);
  const id=rid(),u={id,username:un,name:String(req.body?.name||un).slice(0,40),isBot:true,owner:req.u.id,btoken:id.slice(0,8)+':'+rid()+rid(),ts:Date.now()};
  db.users[id]=u;save();res.json({...pub(u),token:u.btoken});
});
app.delete('/api/bots/:id',auth,(req,res)=>{const u=db.users[req.params.id];if(u?.isBot&&u.owner===req.u.id){delete db.users[u.id];save()}res.json({ok:true})});
function botUpdate(bot,c,m,extra){
  const from=db.users[m.from]||{};
  const upd={update_id:(db.seq[bot.id]=(db.seq[bot.id]||0)+1)};
  const msg={message_id:m.id,from:{id:from.id,is_bot:!!from.isBot,first_name:from.name,username:from.username},chat:{id:c.id,type:c.type==='private'?'private':c.type,title:c.title},date:Math.floor(m.ts/1000),text:m.text||''};
  if(extra?.cb)upd.callback_query={id:rid(),from:msg.from,message:{message_id:m.id,chat:msg.chat},data:extra.cb};else upd.message=msg;
  if(bot.webhook){fetch(bot.webhook,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(upd)}).catch(()=>{});return}
  (bot.queue=bot.queue||[]).push(upd);if(bot.queue.length>500)bot.queue.shift();
}
app.all('/bot:token/:method',(req,res)=>{
  const bot=Object.values(db.users).find(u=>u.isBot&&u.btoken===req.params.token);
  if(!bot)return res.status(401).json({ok:false,description:'Unauthorized'});
  const p={...req.query,...(req.body||{})},ok=r=>res.json({ok:true,result:r});
  switch(req.params.method){
    case'getMe':return ok({id:bot.id,is_bot:true,first_name:bot.name,username:bot.username});
    case'getUpdates':{const off=+p.offset||0;bot.queue=(bot.queue||[]).filter(u=>u.update_id>=off);return ok(bot.queue.slice(0,+p.limit||100))}
    case'setWebhook':bot.webhook=p.url||'';save();return ok(true);
    case'deleteWebhook':bot.webhook='';save();return ok(true);
    case'answerCallbackQuery':return ok(true);
    case'sendMessage':{
      const c=db.chats[p.chat_id];if(!c||!c.members.includes(bot.id))return res.status(400).json({ok:false,description:'Bad Request: chat not found'});
      let rm=p.reply_markup;if(typeof rm==='string'){try{rm=JSON.parse(rm)}catch{rm=null}}
      const buttons=rm?.inline_keyboard?.map(r=>r.map(b=>({text:String(b.text).slice(0,40),cb:b.callback_data,url:b.url})));
      const m=send(c,bot.id,{text:p.text,replyTo:p.reply_to_message_id,buttons});
      return ok({message_id:m.id,chat:{id:c.id},date:Math.floor(m.ts/1000),text:m.text});
    }
    default:return res.status(404).json({ok:false,description:'Method not found'});
  }
});

// ---------- realtime ----------
io.use((s,n)=>{const u=byToken[s.handshake.auth?.token];if(!u)return n(new Error('auth'));s.u=u;n()});
io.on('connection',s=>{
  const u=s.u;if(!online.has(u.id))online.set(u.id,new Set());online.get(u.id).add(s.id);
  io.emit('presence',{id:u.id,online:true});markDelivered(u.id);
  s.on('msg',p=>{const c=db.chats[p?.chatId];if(!c||!canPost(c,u.id))return;
    if(!['text','photo','video','voice','sticker'].includes(p.type||'text'))return;
    if((p.type&&p.type!=='text'&&!String(p.media||'').startsWith('/uploads/')))return;
    if(!p.text&&!p.media)return;send(c,u.id,{type:p.type,text:p.text,media:p.media,audio:p.audio,replyTo:p.replyTo})});
  s.on('read',p=>{const c=db.chats[p?.chatId];if(c&&c.members.includes(u.id))markRead(u.id,c)});
  s.on('cb',p=>{const c=db.chats[p?.chatId];if(!c||!c.members.includes(u.id))return;const m=c.messages.find(x=>x.id===p.msgId);
    const bot=m&&db.users[m.from];if(bot?.isBot)botUpdate(bot,c,{...m,from:u.id,text:''},{cb:String(p.data).slice(0,64)})});
  s.on('call',p=>{if(p?.to)emitTo(p.to,'call',{from:u.id,name:u.name,photo:u.photo,type:p.type,video:p.video,data:p.data})});
  s.on('disconnect',()=>{const set=online.get(u.id);set?.delete(s.id);if(!set?.size){u.last=Date.now();io.emit('presence',{id:u.id,online:false,last:u.last});save()}});
});
srv.listen(process.env.PORT||3000,()=>console.log('Qubix server jalan di port',process.env.PORT||3000));

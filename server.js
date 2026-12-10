const http=require('node:http');
const net=require('node:net');
const tls=require('node:tls');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const ROOT=__dirname;
function loadEnv(){const file=path.join(ROOT,'.env');if(!fs.existsSync(file))return;for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){const m=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);if(m&&!process.env[m[1]])process.env[m[1]]=m[2].replace(/^['"]|['"]$/g,'')}}
loadEnv();
const PORT=Number(process.env.PORT||3000),APP_URL=(process.env.APP_URL||process.env.RENDER_EXTERNAL_URL||process.env.PUBLIC_URL||`http://localhost:${PORT}`).replace(/\/$/,'');
const SMTP_HOST=process.env.SMTP_HOST||'',SMTP_PORT=Number(process.env.SMTP_PORT||587),SMTP_USER=process.env.SMTP_USER||'',SMTP_PASS_RAW=process.env.SMTP_PASS||'',SMTP_PASS=SMTP_HOST==='smtp.gmail.com'?SMTP_PASS_RAW.replace(/\s/g,''):SMTP_PASS_RAW,SMTP_FROM=process.env.SMTP_FROM||SMTP_USER;
const DATA_DIR=process.env.DATA_DIR||ROOT;fs.mkdirSync(DATA_DIR,{recursive:true});
const DATA_FILE=path.join(DATA_DIR,'online-data.json'),USERS_FILE=path.join(DATA_DIR,'member-accounts.json');
const ROSTER=['SoGood PliuStep','Howto PliuStep','Merlin Makujin','Rescue Saidara','Transport Tycoon','Tutoo Pliustep','King PliuStep','Asherah PliuStep','Night PliuStep'];
const sessions=new Map(),pendingRegistrations=new Map();let data={online:{},sessions:{}},users={};
try{data={...data,...JSON.parse(fs.readFileSync(DATA_FILE,'utf8'))}}catch{}
try{users=JSON.parse(fs.readFileSync(USERS_FILE,'utf8'))}catch{}
function saveData(){fs.writeFileSync(DATA_FILE,JSON.stringify(data,null,2))}
function saveUsers(){fs.writeFileSync(USERS_FILE,JSON.stringify(users,null,2))}
function cookies(req){const out={};for(const part of(req.headers.cookie||'').split(';')){const i=part.indexOf('=');if(i<0)continue;try{out[part.slice(0,i).trim()]=decodeURIComponent(part.slice(i+1))}catch{}}return out}
function cookie(name,value,age=604800){return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${APP_URL.startsWith('https:')?'; Secure':''}`}
function json(res,status,value,headers={}){res.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value))}
function readBody(req){return new Promise((resolve,reject)=>{let body='';req.on('data',chunk=>{body+=chunk;if(body.length>8192)req.destroy()});req.on('end',()=>{try{resolve(JSON.parse(body||'{}'))}catch{reject(new Error('รูปแบบข้อมูลไม่ถูกต้อง'))}});req.on('error',reject)})}
function findMember(name){return ROSTER.find(member=>member===String(name||'').trim())||null}
function currentSession(req){return sessions.get(cookies(req).crew_session)||null}
function createSession(res,name){const id=crypto.randomBytes(32).toString('hex');sessions.set(id,{memberName:name,createdAt:Date.now()});return json(res,200,{ok:true,memberName:name},{'Set-Cookie':cookie('crew_session',id)})}
function sameOrigin(req){const origin=req.headers.origin;if(!origin)return true;try{return new URL(origin).host===req.headers.host}catch{return false}}
function emailHash(email){return crypto.createHash('sha256').update(email.toLowerCase()).digest()}
class SmtpChannel{
  constructor(socket){this.socket=socket;this.buffer='';this.lines=[];this.waiters=[];this.responses=[];this.onData=this.handleData.bind(this);socket.on('data',this.onData);socket.on('error',e=>this.fail(e))}
  handleData(chunk){this.buffer+=chunk.toString('utf8');let i;while((i=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,i).replace(/\r$/,'');this.buffer=this.buffer.slice(i+1);this.lines.push(line);if(/^\d{3} /.test(line)){const response=this.lines.join('\n');this.lines=[];const waiter=this.waiters.shift();if(waiter)waiter.resolve(response);else this.responses.push(response)}}}
  fail(error){const waiter=this.waiters.shift();if(waiter)waiter.reject(error);for(const w of this.waiters.splice(0))w.reject(error)}
  response(){if(this.responses.length)return Promise.resolve(this.responses.shift());return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('SMTP response timed out')),20000);this.waiters.push({resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}})})}
  async expect(codes){const reply=await this.response(),code=Number(reply.slice(0,3));if(!codes.includes(code))throw new Error(`SMTP error ${code}: ${reply.split('\n').at(-1)}`);return reply}
  async command(value,codes){this.socket.write(value+'\r\n');return this.expect(codes)}
  detach(){this.socket.removeListener('data',this.onData)}
}
async function sendMail(to,code){
  if(!SMTP_HOST||!SMTP_USER||!SMTP_FROM)throw new Error('กรอก SMTP_HOST, SMTP_USER และ SMTP_FROM ใน .env ก่อน');if(!SMTP_PASS)throw new Error('กรอก SMTP_PASS ด้วย App Password ของ Gmail ในไฟล์ .env ก่อน');
  const host=SMTP_HOST,port=SMTP_PORT;let socket,channel;
  try{
    if(port===465){socket=tls.connect({host,port,servername:host});await new Promise((r,j)=>{socket.once('secureConnect',r);socket.once('error',j)})}
    else{socket=net.connect({host,port});await new Promise((r,j)=>{socket.once('connect',r);socket.once('error',j)})}
    channel=new SmtpChannel(socket);await channel.expect([220]);await channel.command('EHLO pliustep.local',[250]);
    if(port!==465){await channel.command('STARTTLS',[220]);channel.detach();socket=tls.connect({socket,servername:host});await new Promise((r,j)=>{socket.once('secureConnect',r);socket.once('error',j)});channel=new SmtpChannel(socket);await channel.command('EHLO pliustep.local',[250])}
    await channel.command('AUTH LOGIN',[334]);await channel.command(Buffer.from(SMTP_USER).toString('base64'),[334]);await channel.command(Buffer.from(SMTP_PASS).toString('base64'),[235]);
    await channel.command(`MAIL FROM:<${SMTP_FROM}>`,[250]);await channel.command(`RCPT TO:<${to}>`,[250,251]);await channel.command('DATA',[354]);
    const subject=Buffer.from('รหัสยืนยันสมัครสมาชิก PliuStep').toString('base64'),body=Buffer.from(`รหัสยืนยันของคุณคือ ${code}\nรหัสนี้ใช้ได้ 10 นาที หากคุณไม่ได้สมัครสมาชิก สามารถละเว้นอีเมลนี้ได้`,'utf8').toString('base64').match(/.{1,76}/g).join('\r\n');
    socket.write(`From: <${SMTP_FROM}>\r\nTo: <${to}>\r\nSubject: =?UTF-8?B?${subject}?=\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${body}\r\n.\r\n`);await channel.expect([250]);await channel.command('QUIT',[221]);socket.end();
  }catch(error){if(socket)socket.destroy();throw error}
}
async function handle(req,res){const url=new URL(req.url,APP_URL);
  if(url.pathname==='/api/auth/register'&&req.method==='POST'){
    if(!sameOrigin(req))return json(res,403,{error:'คำขอไม่ถูกต้อง'});let body;try{body=await readBody(req)}catch{return json(res,400,{error:'กรอกข้อมูลให้ครบ'})}
    const name=String(body.name||'').trim(),email=String(body.email||'').trim(),password=String(body.password||''),confirm=String(body.confirmPassword||''),member=findMember(name),emailLower=email.toLowerCase();
    if(!member)return json(res,403,{error:'ชื่อต้องตรงกับรายชื่อสมาชิกทุกตัวอักษร'});
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))return json(res,400,{error:'กรุณากรอกอีเมลให้ถูกต้อง'});
    if(password.length<8)return json(res,400,{error:'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร'});
    if(password!==confirm)return json(res,400,{error:'รหัสผ่านทั้งสองช่องไม่ตรงกัน'});
    if(users[member])return json(res,409,{error:'ชื่อนี้มีบัญชีแล้ว กรุณาเข้าสู่ระบบด้วยชื่อเดิม'});
    if(Object.entries(users).some(([accountName,account])=>accountName!==member&&(account.email||'').toLowerCase()===emailLower))return json(res,409,{error:'อีเมลนี้ถูกใช้สมัครแล้ว'});
    const now=Date.now();for(const [pendingEmail,pending] of pendingRegistrations){if(pending.expiresAt<=now)pendingRegistrations.delete(pendingEmail)}
    const pendingName=[...pendingRegistrations.entries()].find(([,pending])=>pending.name===member);
    if(pendingName&&pendingName[0]!==emailLower)return json(res,409,{error:'ชื่อนี้กำลังรอยืนยันการสมัครด้วยอีเมลอื่นอยู่'});
    const pendingEmail=pendingRegistrations.get(emailLower);
    if(pendingEmail&&pendingEmail.name!==member)return json(res,409,{error:'อีเมลนี้กำลังใช้สมัครด้วยชื่อสมาชิกอื่นอยู่'});
    const salt=crypto.randomBytes(16).toString('hex'),hash=crypto.scryptSync(password,salt,64).toString('hex'),code=String(crypto.randomInt(100000,1000000));
    pendingRegistrations.set(emailLower,{name:member,email,salt,hash,codeHash:emailHash(code),expiresAt:Date.now()+10*60*1000});
    try{await sendMail(email,code)}catch(error){pendingRegistrations.delete(emailLower);const message=SMTP_HOST==='smtp.gmail.com'&&/SMTP error (535|534)/.test(error.message||'')?'Gmail ปฏิเสธข้อมูล SMTP กรุณาใช้ App Password 16 ตัวอักษร พร้อมอีเมล Gmail เต็มของบัญชี':error.message||'ส่งรหัสยืนยันไม่สำเร็จ';return json(res,503,{error:message})}
    return json(res,200,{ok:true,needsVerification:true,email});
  }
  if(url.pathname==='/api/auth/verify-email'&&req.method==='POST'){
    if(!sameOrigin(req))return json(res,403,{error:'คำขอไม่ถูกต้อง'});let body;try{body=await readBody(req)}catch{return json(res,400,{error:'กรอกรหัสยืนยัน'})}
    const email=String(body.email||'').trim().toLowerCase(),pending=pendingRegistrations.get(email),provided=String(body.code||'').trim();
    if(!pending||pending.expiresAt<Date.now()){pendingRegistrations.delete(email);return json(res,400,{error:'รหัสหมดอายุหรือไม่พบคำขอสมัคร กรุณาสมัครใหม่'})}
    const digest=emailHash(provided);if(digest.length!==pending.codeHash.length||!crypto.timingSafeEqual(digest,pending.codeHash))return json(res,400,{error:'รหัสยืนยันไม่ถูกต้อง'});
    if(users[pending.name]?.verifiedAt||Object.entries(users).some(([accountName,account])=>accountName!==pending.name&&(account.email||'').toLowerCase()===email))return json(res,409,{error:'ชื่อหรืออีเมลนี้สมัครไปแล้ว'});
    users[pending.name]={email:pending.email,salt:pending.salt,hash:pending.hash,verifiedAt:Date.now()};saveUsers();pendingRegistrations.delete(email);return createSession(res,pending.name);
  }
  if(url.pathname==='/api/auth/login'&&req.method==='POST'){
    if(!sameOrigin(req))return json(res,403,{error:'คำขอไม่ถูกต้อง'});let body;try{body=await readBody(req)}catch{return json(res,400,{error:'กรอกชื่อและรหัสผ่านให้ครบ'})}
    const name=String(body.name||'').trim(),password=String(body.password||''),member=findMember(name),account=member&&users[member];
    if(!member)return json(res,403,{error:'ชื่อต้องตรงกับรายชื่อสมาชิกทุกตัวอักษร'});if(!account)return json(res,401,{error:'ยังไม่มีบัญชีชื่อนี้ กรุณาสมัครสมาชิกก่อน'});
    const attempt=crypto.scryptSync(password,account.salt,64),stored=Buffer.from(account.hash,'hex');if(attempt.length!==stored.length||!crypto.timingSafeEqual(attempt,stored))return json(res,401,{error:'ชื่อหรือรหัสผ่านไม่ถูกต้อง'});
    return createSession(res,member);
  }
  if(url.pathname==='/api/auth/logout'&&req.method==='POST'){if(!sameOrigin(req))return json(res,403,{error:'คำขอไม่ถูกต้อง'});const id=cookies(req).crew_session;if(id)sessions.delete(id);return json(res,200,{ok:true},{'Set-Cookie':cookie('crew_session','',0)})}
  if(url.pathname==='/api/me'&&req.method==='GET'){const session=currentSession(req);return json(res,200,session?{authenticated:true,memberName:session.memberName,matchedMember:session.memberName}:{authenticated:false})}
  if(url.pathname==='/api/state'&&req.method==='GET')return json(res,200,data);
  if(url.pathname==='/api/checkin'&&req.method==='POST'){
    if(!sameOrigin(req))return json(res,403,{error:'คำขอไม่ถูกต้อง'});const session=currentSession(req);if(!session)return json(res,401,{error:'กรุณาเข้าสู่ระบบก่อนเช็กอิน'});
    let body;try{body=await readBody(req)}catch{return json(res,400,{error:'รูปแบบข้อมูลไม่ถูกต้อง'})}if(body.name!==session.memberName||!findMember(body.name))return json(res,403,{error:'ชื่อบัญชีไม่ตรงกับรายชื่อสมาชิก จึงเช็กอินไม่ได้'});
    const name=session.memberName;if(data.online[name]){const open=(data.sessions[name]||[]).at(-1);if(open&&!open.end)open.end=Date.now();data.online[name]=false}else{data.sessions[name]=data.sessions[name]||[];data.sessions[name].push({start:Date.now(),end:null});data.online[name]=true}saveData();return json(res,200,{ok:true});
  }
  if(url.pathname==='/gang-music.mp4'&&req.method==='GET'){
    const audio=path.join(ROOT,'gang-music.mp4');if(!fs.existsSync(audio))return json(res,404,{error:'ไม่พบไฟล์เพลง'});const stat=fs.statSync(audio),range=req.headers.range;
    if(range){const parts=range.match(/bytes=(\d*)-(\d*)/);if(!parts)return json(res,416,{error:'ช่วงไฟล์ไม่ถูกต้อง'});const start=parts[1]?Number(parts[1]):0,end=parts[2]?Math.min(Number(parts[2]),stat.size-1):stat.size-1;if(start>end||start>=stat.size)return json(res,416,{error:'ช่วงไฟล์ไม่ถูกต้อง'});res.writeHead(206,{'Content-Type':'audio/mp4','Accept-Ranges':'bytes','Content-Length':end-start+1,'Content-Range':`bytes ${start}-${end}/${stat.size}`,'Cache-Control':'no-store'});return fs.createReadStream(audio,{start,end}).pipe(res)}
    res.writeHead(200,{'Content-Type':'audio/mp4','Accept-Ranges':'bytes','Content-Length':stat.size,'Cache-Control':'no-store'});return fs.createReadStream(audio).pipe(res);
  }  if(url.pathname!=='/'&&url.pathname!=='/index.html')return json(res,404,{error:'ไม่พบหน้าเว็บ'});
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});fs.createReadStream(path.join(ROOT,'index.html')).pipe(res);
}
const httpServer=http.createServer((req,res)=>handle(req,res).catch(error=>{console.error(error);if(!res.headersSent)json(res,500,{error:'เกิดข้อผิดพลาดในเซิร์ฟเวอร์'})}));
const LISTEN_HOST=process.env.IP||process.env.HOST;
const onListening=()=>console.log(`PliuStep crew board: ${APP_URL}`);
if(LISTEN_HOST)httpServer.listen(PORT,LISTEN_HOST,onListening);else httpServer.listen(PORT,onListening);






const http=require('http'),crypto=require('crypto'),{DatabaseSync}=require('node:sqlite');
const {FedaPay,Transaction,Webhook}=require('fedapay');
const E=process.env, URL_=E.APP_URL||'http://localhost:3000', ORIGIN=new URL(URL_).origin;
FedaPay.setApiKey(E.FEDAPAY_SECRET_KEY||''); FedaPay.setEnvironment(E.FEDAPAY_ENV||'sandbox');
const db=new DatabaseSync(E.DB_FILE||'cagnotte.db');
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT,email TEXT UNIQUE,pass TEXT,admin INT DEFAULT 0,active INT DEFAULT 1,invite TEXT);
CREATE TABLE IF NOT EXISTS sessions(h TEXT PRIMARY KEY,uid INT,exp INT);
CREATE TABLE IF NOT EXISTS goals(id INTEGER PRIMARY KEY,name TEXT,target INT,ends TEXT,grp INT);
CREATE TABLE IF NOT EXISTS members(goal INT REFERENCES goals,uid INT REFERENCES users,PRIMARY KEY(goal,uid));
CREATE TABLE IF NOT EXISTS tx(id INTEGER PRIMARY KEY,goal INT,uid INT,amount INT,status TEXT,feda TEXT UNIQUE,created TEXT DEFAULT CURRENT_TIMESTAMP);`);
const q=(s,...a)=>db.prepare(s).all(...a), one=(s,...a)=>db.prepare(s).get(...a), run=(s,...a)=>db.prepare(s).run(...a);
const sha=s=>crypto.createHash('sha256').update(s).digest('hex'), rnd=()=>crypto.randomBytes(32).toString('hex');
const hash=(p,s=rnd())=>s+':'+crypto.scryptSync(p,s,64).toString('hex');
const check=(p,h)=>!!h&&crypto.timingSafeEqual(Buffer.from(hash(p,h.split(':')[0])),Buffer.from(h));
if(!one('SELECT 1 FROM users')){
 if(!E.ADMIN_EMAIL||(E.ADMIN_PASSWORD||'').length<10) throw Error('Définissez ADMIN_EMAIL et ADMIN_PASSWORD (10 caractères min.)');
 run('INSERT INTO users(name,email,pass,admin) VALUES(?,?,?,1)',E.ADMIN_NAME||'Admin',E.ADMIN_EMAIL.toLowerCase(),hash(E.ADMIN_PASSWORD));
}
const h=s=>String(s??'').replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
const F=n=>Number(n||0).toLocaleString('fr-FR')+' XOF';
const STAT={approved:'Confirmé',pending:'En attente',declined:'Refusé',canceled:'Annulé'};
const CSS=`*{box-sizing:border-box}body{margin:0;font:15px 'Plus Jakarta Sans',system-ui,sans-serif;background:#f3f2fc;color:#14143a;display:flex;min-height:100vh}
nav{width:220px;background:#17163f;color:#fff;padding:24px 16px;display:flex;flex-direction:column;gap:6px}nav a{color:#fff;text-decoration:none;padding:11px;border-radius:10px}nav a:hover{background:#2d2a78}
main{flex:1;padding:28px;max-width:1000px;min-width:0}.g{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:16px;margin-bottom:16px}
.c{background:#fff;border-radius:16px;padding:18px;margin-bottom:16px;overflow-x:auto}.g .c{margin:0}.big{font-size:26px;font-weight:800}
.bar{height:9px;background:#e4e3f3;border-radius:9px;margin:10px 0}.bar i{display:block;height:100%;background:#17b364;border-radius:9px}
input,select,button{font:inherit;padding:11px;border-radius:10px;border:1px solid #d5d3ee;width:100%;margin:5px 0}button{background:#4b35e0;color:#fff;border:0;font-weight:700;cursor:pointer}
table{width:100%;border-collapse:collapse}td,th{padding:9px;text-align:left;border-bottom:1px solid #eee}a{color:#4b35e0}
@media(max-width:700px){body{display:block}nav{width:auto;flex-direction:row;flex-wrap:wrap;padding:10px}main{padding:14px}}`;
const page=(u,title,body)=>`<!doctype html><html lang=fr><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${h(title)}</title><link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;700;800&display=swap" rel=stylesheet><style>${CSS}</style>
${u?`<nav><b class=big>Ma Cagnotte</b><a href=/>Tableau de bord</a><a href=/transactions>Transactions</a><a href=/export.csv>Exporter en CSV</a>${u.admin?'<a href=/membres>Membres</a>':''}<a href=/sortir>Se déconnecter</a></nav>`:''}<main><h1>${h(title)}</h1>${body}</main>`;
const form=(a,f,b)=>`<form method=post action="${a}">${f}<button>${b}</button></form>`;
const inp=(n,l,t='text',x='')=>`<label>${l}<input name=${n} type=${t} required ${x}></label>`;
const total=g=>one("SELECT COALESCE(SUM(amount),0) s FROM tx WHERE goal=? AND status='approved'",g).s;
const card=g=>{const s=total(g.id),p=Math.min(100,Math.round(s*100/g.target));return `<div class=c><b>${h(g.name)}</b> (${g.grp?'groupe':'personnel'})<div class=big>${F(s)}</div><div class=bar><i style="width:${p}%"></i></div>${p} % de ${F(g.target)}, échéance ${h(g.ends)}<br><a href=/epargne/${g.id}>Voir et déposer</a></div>`};
const txs=u=>q(`SELECT t.*,u.name who,g.name goalname FROM tx t JOIN users u ON u.id=t.uid JOIN goals g ON g.id=t.goal ${u.admin?'':'WHERE t.goal IN (SELECT goal FROM members WHERE uid=?)'} ORDER BY t.id DESC`,...(u.admin?[]:[u.id]));
const table=l=>l.length?`<div class=c><table><tr><th>Membre<th>Épargne<th>Montant<th>Date<th>Statut</tr>${l.map(t=>`<tr><td>${h(t.who)}<td>${h(t.goalname)}<td>${F(t.amount)}<td>${t.created.slice(0,10)}<td>${STAT[t.status]||h(t.status)}${t.status=='pending'?` <a href="/retour?tx=${t.id}">Vérifier</a>`:''}`).join('')}</table></div>`:'<div class=c>Aucun dépôt pour le moment.</div>';

// Seule source de vérité : le statut relu chez FedaPay avec la clé secrète.
async function sync(t){
 if(!t?.feda||t.status=='approved')return;
 const r=await Transaction.retrieve(t.feda);
 if(r.status=='approved'&&Number(r.amount)!==t.amount)return;
 run("UPDATE tx SET status=? WHERE id=? AND status!='approved'",r.status,t.id);
}
const tries=new Map();
http.createServer(async(req,res)=>{
 const send=(c,b,type='text/html',extra={})=>{res.writeHead(c,{'content-type':type+';charset=utf-8','x-frame-options':'DENY','x-content-type-options':'nosniff',...extra});res.end(b)};
 const go=(to,extra={})=>send(303,'',undefined,{location:to,...extra});
 try{
  const url=new URL(req.url,URL_),p=url.pathname,post=req.method=='POST';
  let raw='';for await(const c of req){raw+=c;if(raw.length>1e5)return send(413,'Trop grand')}
  if(p=='/webhook'&&post){
   let ev;try{ev=Webhook.constructEvent(raw,req.headers['x-fedapay-signature'],E.FEDAPAY_WEBHOOK_SECRET)}catch{return send(400,'Signature invalide')}
   await sync(one('SELECT * FROM tx WHERE feda=?',String(ev.entity?.id)));return send(200,'ok');
  }
  if(post&&req.headers.origin!==ORIGIN)return send(403,'Origine refusée');
  const f=Object.fromEntries(new URLSearchParams(raw));
  const tok=/(?:^|; )s=(\w+)/.exec(req.headers.cookie||'')?.[1];
  const u=tok&&one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.uid WHERE h=? AND exp>? AND active=1',sha(tok),Date.now());
  const login=id=>{const t=rnd();run('INSERT INTO sessions VALUES(?,?,?)',sha(t),id,Date.now()+864e5);return go('/',{'set-cookie':`s=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${ORIGIN.startsWith('https')?'; Secure':''}`})};
  if(p=='/connexion'){
   if(post){
    const k=String(f.email).toLowerCase(),n=tries.get(k)||{c:0,at:Date.now()};
    if(Date.now()-n.at>9e5){n.c=0;n.at=Date.now()}
    if(n.c>=5)return send(429,'Trop de tentatives, réessayez dans 15 minutes.');
    const x=one('SELECT * FROM users WHERE email=? AND active=1',k);
    if(x&&check(f.password||'',x.pass)){tries.delete(k);return login(x.id)}
    n.c++;tries.set(k,n);
   }
   return send(200,page(null,'Connexion',(post?'<p>Email ou mot de passe incorrect.</p>':'')+form('/connexion',inp('email','Email','email')+inp('password','Mot de passe','password'),'Se connecter')));
  }
  if(p=='/invitation'){
   const code=post?f.code:url.searchParams.get('code'),x=code&&one('SELECT id FROM users WHERE invite=?',sha(code));
   if(!x)return send(404,'Invitation invalide ou déjà utilisée.');
   if(post&&f.password.length>=10){run('UPDATE users SET pass=?,invite=NULL WHERE id=?',hash(f.password),x.id);return login(x.id)}
   return send(200,page(null,'Choisissez votre mot de passe',form('/invitation',`<input type=hidden name=code value="${h(code)}">`+inp('password','10 caractères minimum','password','minlength=10'),'Activer mon compte')));
  }
  if(!u)return go('/connexion');
  if(p=='/sortir'){run('DELETE FROM sessions WHERE h=?',sha(tok));return go('/connexion')}
  const mine=q(u.admin?'SELECT * FROM goals':'SELECT * FROM goals WHERE id IN (SELECT goal FROM members WHERE uid=?)',...(u.admin?[]:[u.id]));
  if(p=='/'){
   if(post){
    const target=Number(f.target);if(!f.name||!Number.isInteger(target)||target<100||!f.ends)return send(400,'Champs invalides');
    const id=run('INSERT INTO goals(name,target,ends,grp) VALUES(?,?,?,?)',f.name,target,f.ends,u.admin&&f.grp=='1'?1:0).lastInsertRowid;
    run('INSERT INTO members VALUES(?,?)',id,u.id);return go('/epargne/'+id);
   }
   const sum=mine.reduce((a,g)=>a+total(g.id),0);
   return send(200,page(u,`Bonjour ${u.name} !`,`<div class=c>Total confirmé<div class=big>${F(sum)}</div></div><div class=g>${mine.map(card).join('')}</div><h2>Derniers dépôts</h2>${table(txs(u).slice(0,5))}<div class=c><h2>Nouvelle épargne</h2>${form('/',inp('name','Nom')+inp('target','Objectif (XOF)','number','min=100')+inp('ends','Échéance','date',`value=${new Date().getFullYear()}-12-31`)+(u.admin?'<select name=grp><option value=0>Personnelle<option value=1>De groupe</select>':''),'Créer')}</div>`));
  }
  const m=/^\/epargne\/(\d+)$/.exec(p);
  if(m){
   const g=mine.find(x=>x.id==m[1]);if(!g)return send(404,'Introuvable');
   const isMember=one('SELECT 1 FROM members WHERE goal=? AND uid=?',g.id,u.id);
   if(post&&f.add){if(!u.admin||!g.grp)return send(403,'Interdit');run('INSERT OR IGNORE INTO members VALUES(?,?)',g.id,Number(f.add));return go(p)}
   if(post){
    const amount=Number(f.amount);
    if(!isMember||!Number.isInteger(amount)||amount<100)return send(400,'Dépôt refusé (minimum 100 XOF).');
    const id=Number(run("INSERT INTO tx(goal,uid,amount,status) VALUES(?,?,?,'pending')",g.id,u.id,amount).lastInsertRowid);
    const [first,...last]=u.name.split(' ');
    const t=await Transaction.create({description:'Épargne '+g.name,amount,currency:{iso:'XOF'},callback_url:`${URL_}/retour?tx=${id}`,customer:{firstname:first,lastname:last.join(' ')||first,email:u.email}});
    run('UPDATE tx SET feda=? WHERE id=?',String(t.id),id);
    return go((await t.generateToken()).url);
   }
   const who=q("SELECT u.name,COALESCE(SUM(t.amount),0) s FROM members m JOIN users u ON u.id=m.uid LEFT JOIN tx t ON t.goal=m.goal AND t.uid=u.id AND t.status='approved' WHERE m.goal=? GROUP BY u.id",g.id);
   return send(200,page(u,g.name,card(g)+`<div class=c><h2>Contributions (part de chacun)</h2><table>${who.map(w=>`<tr><td>${h(w.name)}<td>${F(w.s)}`).join('')}</table></div>${isMember?`<div class=c>${form(p,inp('amount','Montant (XOF)','number','min=100'),'Déposer avec FedaPay')}</div>`:''}${u.admin&&g.grp?`<div class=c>${form(p,`<select name=add>${q('SELECT id,name FROM users WHERE active=1').map(x=>`<option value=${x.id}>${h(x.name)}`).join('')}</select>`,'Ajouter au groupe')}</div>`:''}`));
  }
  if(p=='/retour'){const t=one('SELECT * FROM tx WHERE id=?',Number(url.searchParams.get('tx')));if(t&&(u.admin||t.uid==u.id))await sync(t);return go('/transactions')}
  if(p=='/transactions')return send(200,page(u,'Transactions',table(txs(u))));
  if(p=='/export.csv'){
   const cell=v=>`"${String(v??'').replace(/^[=+\-@]/,"'$&").replace(/"/g,'""')}"`;
   const rows=[['Membre','Épargne','Montant','Date','Statut','Référence FedaPay'],...txs(u).map(t=>[t.who,t.goalname,t.amount,t.created,STAT[t.status]||t.status,t.feda])];
   return send(200,'\ufeff'+rows.map(r=>r.map(cell).join(';')).join('\n'),'text/csv',{'content-disposition':'attachment; filename=cagnotte.csv'});
  }
  if(p=='/membres'&&u.admin){
   let msg='';
   if(post&&f.toggle)run('UPDATE users SET active=1-active WHERE id=? AND admin=0',Number(f.toggle));
   else if(post){const code=rnd();try{run('INSERT INTO users(name,email,invite) VALUES(?,?,?)',f.name,f.email.toLowerCase(),sha(code));msg=`<div class=c>Envoyez ce lien (affiché une seule fois) :<br>${h(URL_)}/invitation?code=${code}</div>`}catch{msg='<p>Cet email existe déjà.</p>'}}
   return send(200,page(u,'Membres',msg+`<div class=c>${form(p,inp('name','Nom')+inp('email','Email','email'),'Inviter')}</div>`+q('SELECT * FROM users WHERE admin=0').map(x=>`<div class=c>${h(x.name)}, ${h(x.email)}${form(p,`<input type=hidden name=toggle value=${x.id}>`,x.active?'Désactiver':'Réactiver')}</div>`).join('')));
  }
  send(404,'Page introuvable');
 }catch(e){console.error(e.message);if(!res.headersSent)send(500,'Une erreur est survenue (paiement ou serveur). Vérifiez vos transactions.')}
}).listen(E.PORT||3000,()=>console.log('Ma Cagnotte : '+URL_));

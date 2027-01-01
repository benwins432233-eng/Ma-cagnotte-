const http=require('http'),crypto=require('crypto'),mysql=require('mysql2/promise');
const {FedaPay,Transaction,Webhook}=require('fedapay');
const E=process.env, URL_=(E.APP_URL||(E.VERCEL_PROJECT_PRODUCTION_URL?'https://'+E.VERCEL_PROJECT_PRODUCTION_URL:'http://localhost:3000')).replace(/\/$/,''), ORIGIN=new URL(URL_).origin;
FedaPay.setApiKey(E.FEDAPAY_SECRET_KEY||''); FedaPay.setEnvironment(E.FEDAPAY_ENV||'sandbox');
// Tolère les erreurs de copier-coller (guillemets, préfixe « DATABASE_URL= », caractères spéciaux dans le mot de passe).
const dbConfig=raw=>{
 const v=String(raw||'').trim().replace(/^DATABASE_URL\s*=\s*/,'').replace(/^["']|["']$/g,'').trim();
 if(!v)throw Error('CONFIG: DATABASE_URL manquante');
 const m=/^mysql:\/\/([^:]+):(.*)@([^@/:?#]+)(?::(\d+))?(?:\/([^?#]*))?(?:[?#].*)?$/.exec(v);
 if(!m)throw Error('CONFIG: DATABASE_URL invalide, format attendu mysql://utilisateur:motdepasse@hote:4000/base');
 const dec=x=>{try{return decodeURIComponent(x)}catch{return x}};
 return {host:m[3],port:Number(m[4]||4000),user:dec(m[1]),password:dec(m[2]),database:m[5]||'test'};
};
let pool;
const db=()=>{if(!pool){const c=dbConfig(E.DATABASE_URL);
 pool=mysql.createPool({...c,ssl:['localhost','127.0.0.1'].includes(c.host)?undefined:{minVersion:'TLSv1.2',rejectUnauthorized:true},connectionLimit:3,decimalNumbers:true,dateStrings:true})}return pool};
const q=async(s,...a)=>(await db().query(s,a))[0], one=async(s,...a)=>(await q(s,...a))[0], run=q;
const SCHEMA=['users(id BIGINT AUTO_INCREMENT PRIMARY KEY,name VARCHAR(100),email VARCHAR(190) UNIQUE,pass VARCHAR(255),admin INT DEFAULT 0,active INT DEFAULT 1,invite VARCHAR(64))',
'sessions(h VARCHAR(64) PRIMARY KEY,uid BIGINT,exp BIGINT)','goals(id BIGINT AUTO_INCREMENT PRIMARY KEY,name VARCHAR(150),target BIGINT,ends VARCHAR(10),grp INT)',
'members(goal BIGINT,uid BIGINT,PRIMARY KEY(goal,uid))','tx(id BIGINT AUTO_INCREMENT PRIMARY KEY,goal BIGINT,uid BIGINT,amount BIGINT,status VARCHAR(30),feda VARCHAR(64) UNIQUE,created TIMESTAMP DEFAULT CURRENT_TIMESTAMP)',
'tries(email VARCHAR(190) PRIMARY KEY,c INT,at BIGINT)'];
const sha=s=>crypto.createHash('sha256').update(s).digest('hex'), rnd=()=>crypto.randomBytes(32).toString('hex');
const hash=(p,s=rnd())=>s+':'+crypto.scryptSync(p,s,64).toString('hex');
const check=(p,h)=>!!h&&crypto.timingSafeEqual(Buffer.from(hash(p,h.split(':')[0])),Buffer.from(h));
let ready;
async function init(){
 for(const t of SCHEMA)await q('CREATE TABLE IF NOT EXISTS '+t);
 // Migration : suppression logique, l'historique financier est conservé.
 try{await q('ALTER TABLE goals ADD COLUMN deleted INT DEFAULT 0')}catch(e){if(e.code!=='ER_DUP_FIELDNAME')throw e}
 if(await one('SELECT 1 FROM users LIMIT 1'))return;
 if(!E.ADMIN_EMAIL||(E.ADMIN_PASSWORD||'').length<10)throw Error('CONFIG: Définissez ADMIN_EMAIL et ADMIN_PASSWORD (10 caractères min.)');
 await run('INSERT IGNORE INTO users(name,email,pass,admin) VALUES(?,?,?,1)',E.ADMIN_NAME||'Admin',E.ADMIN_EMAIL.toLowerCase(),hash(E.ADMIN_PASSWORD));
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
table{width:100%;border-collapse:collapse}td,th{padding:9px;text-align:left;border-bottom:1px solid #eee}a{color:#4b35e0}.danger{color:#c62828}.danger~form button{background:#c62828}
@media(max-width:700px){body{display:block}nav{width:auto;flex-direction:row;flex-wrap:wrap;padding:10px}main{padding:14px}}`;
const page=(u,title,body)=>`<!doctype html><html lang=fr><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${h(title)}</title><link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;700;800&display=swap" rel=stylesheet><style>${CSS}</style>
${u?`<nav><b class=big>Ma Cagnotte</b><a href=/>Tableau de bord</a><a href=/transactions>Transactions</a><a href=/export.csv>Exporter en CSV</a>${u.admin?'<a href=/membres>Membres</a>':''}<a href=/sortir>Se déconnecter</a></nav>`:''}<main><h1>${h(title)}</h1>${body}</main>`;
const form=(a,f,b)=>`<form method=post action="${a}">${f}<button>${b}</button></form>`;
const inp=(n,l,t='text',x='')=>`<label>${l}<input name=${n} type=${t} required ${x}></label>`;
const total=async g=>(await one("SELECT COALESCE(SUM(amount),0) s FROM tx WHERE goal=? AND status='approved'",g)).s;
const card=async g=>{const s=await total(g.id),p=Math.min(100,Math.round(s*100/g.target));return `<div class=c><b>${h(g.name)}</b> (${g.grp?'groupe':'personnel'})<div class=big>${F(s)}</div><div class=bar><i style="width:${p}%"></i></div>${p} % de ${F(g.target)}, échéance ${h(g.ends)}<br><a href=/epargne/${g.id}>Voir et déposer</a></div>`};
const txs=u=>q(`SELECT t.*,u.name who,IF(g.deleted=1,CONCAT(g.name,' (supprimé)'),g.name) goalname FROM tx t JOIN users u ON u.id=t.uid JOIN goals g ON g.id=t.goal ${u.admin?'':'WHERE t.goal IN (SELECT goal FROM members WHERE uid=?)'} ORDER BY t.id DESC`,...(u.admin?[]:[u.id]));
const table=l=>l.length?`<div class=c><table><tr><th>Membre<th>Épargne<th>Montant<th>Date<th>Statut</tr>${l.map(t=>`<tr><td>${h(t.who)}<td>${h(t.goalname)}<td>${F(t.amount)}<td>${t.created.slice(0,10)}<td>${STAT[t.status]||h(t.status)}${t.status=='pending'?` <a href="/retour?tx=${t.id}">Vérifier</a>`:''}`).join('')}</table></div>`:'<div class=c>Aucun dépôt pour le moment.</div>';

// Seule source de vérité : le statut relu chez FedaPay avec la clé secrète.
async function sync(t){
 if(!t?.feda||t.status=='approved')return;
 const r=await Transaction.retrieve(t.feda);
 const status=r.status=='transferred'?'approved':r.status;
 if(status=='approved'&&Number(r.amount)!==t.amount)return;
 await run("UPDATE tx SET status=? WHERE id=? AND status!='approved'",status,t.id);
}
module.exports=async(req,res)=>{
 const send=(c,b,type='text/html',extra={})=>{res.writeHead(c,{'content-type':type+';charset=utf-8','x-frame-options':'DENY','x-content-type-options':'nosniff',...extra});res.end(b)};
 const go=(to,extra={})=>send(303,'',undefined,{location:to,...extra});
 try{
  await(ready||=init().catch(e=>{ready=null;throw e}));
  const url=new URL(req.url,URL_),p=url.pathname,post=req.method=='POST';
  let raw='';for await(const c of req){raw+=c;if(raw.length>1e5)return send(413,'Trop grand')}
  if(p=='/webhook'&&post){
   let ev;try{ev=Webhook.constructEvent(raw,req.headers['x-fedapay-signature'],E.FEDAPAY_WEBHOOK_SECRET)}catch{return send(400,'Signature invalide')}
   await sync(await one('SELECT * FROM tx WHERE feda=?',String(ev.entity?.id)));return send(200,'ok');
  }
  const host=(()=>{try{return new URL(req.headers.origin).host}catch{return null}})();
  if(post&&req.headers.origin!==ORIGIN&&host!==req.headers.host)return send(403,'Origine refusée');
  const f=Object.fromEntries(new URLSearchParams(raw));
  const tok=/(?:^|; )s=(\w+)/.exec(req.headers.cookie||'')?.[1];
  const u=tok&&await one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.uid WHERE h=? AND exp>? AND active=1',sha(tok),Date.now());
  const login=async id=>{const t=rnd();await run('INSERT INTO sessions VALUES(?,?,?)',sha(t),id,Date.now()+864e5);return go('/',{'set-cookie':`s=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${ORIGIN.startsWith('https')?'; Secure':''}`})};
  if(p=='/connexion'){
   if(post){
    const k=String(f.email).toLowerCase(),n=(await one('SELECT c,at FROM tries WHERE email=?',k))||{c:0,at:Date.now()};
    if(Date.now()-n.at>9e5){n.c=0;n.at=Date.now()}
    if(n.c>=5)return send(429,'Trop de tentatives, réessayez dans 15 minutes.');
    const x=await one('SELECT * FROM users WHERE email=? AND active=1',k);
    if(x&&check(f.password||'',x.pass)){await run('DELETE FROM tries WHERE email=?',k);return await login(x.id)}
    await run('REPLACE INTO tries VALUES(?,?,?)',k,n.c+1,n.at);
   }
   return send(200,page(null,'Connexion',(post?'<p>Email ou mot de passe incorrect.</p>':'')+form('/connexion',inp('email','Email','email')+inp('password','Mot de passe','password'),'Se connecter')));
  }
  if(p=='/invitation'){
   const code=post?f.code:url.searchParams.get('code'),x=code&&await one('SELECT id FROM users WHERE invite=?',sha(code));
   if(!x)return send(404,'Invitation invalide ou déjà utilisée.');
   if(post&&f.password.length>=10){await run('UPDATE users SET pass=?,invite=NULL WHERE id=?',hash(f.password),x.id);return await login(x.id)}
   return send(200,page(null,'Choisissez votre mot de passe',form('/invitation',`<input type=hidden name=code value="${h(code)}">`+inp('password','10 caractères minimum','password','minlength=10'),'Activer mon compte')));
  }
  if(!u)return go('/connexion');
  if(p=='/sortir'){await run('DELETE FROM sessions WHERE h=?',sha(tok));return go('/connexion')}
  const mine=await q(u.admin?'SELECT * FROM goals WHERE deleted=0':'SELECT * FROM goals WHERE deleted=0 AND id IN (SELECT goal FROM members WHERE uid=?)',...(u.admin?[]:[u.id]));
  if(p=='/'){
   if(post){
    const target=Number(f.target);if(!f.name||!Number.isInteger(target)||target<100||!f.ends)return send(400,'Champs invalides');
    const {insertId:id}=await run('INSERT INTO goals(name,target,ends,grp) VALUES(?,?,?,?)',f.name,target,f.ends,u.admin&&f.grp=='1'?1:0);
    await run('INSERT INTO members VALUES(?,?)',id,u.id);return go('/epargne/'+id);
   }
   const sum=(await Promise.all(mine.map(g=>total(g.id)))).reduce((a,b)=>a+b,0),cards=(await Promise.all(mine.map(card))).join('');
   return send(200,page(u,`Bonjour ${u.name} !`,`<div class=c>Total confirmé<div class=big>${F(sum)}</div></div><div class=g>${cards}</div><h2>Derniers dépôts</h2>${table((await txs(u)).slice(0,5))}<div class=c><h2>Nouvelle épargne</h2>${form('/',inp('name','Nom')+inp('target','Objectif (XOF)','number','min=100')+inp('ends','Échéance','date',`value=${new Date().getFullYear()}-12-31`)+(u.admin?'<select name=grp><option value=0>Personnelle<option value=1>De groupe</select>':''),'Créer')}</div>`));
  }
  const m=/^\/epargne\/(\d+)$/.exec(p);
  if(m){
   const g=mine.find(x=>x.id==m[1]);if(!g)return send(404,'Introuvable');
   const isMember=await one('SELECT 1 FROM members WHERE goal=? AND uid=?',g.id,u.id);
   // Admin : tout. Membre : uniquement ses épargnes personnelles.
   const canManage=!!(u.admin||(!g.grp&&isMember));
   let err='';
   if(post&&(f.action=='rename'||f.action=='delete')){
    if(!canManage)return send(403,'Interdit');
    if(f.action=='rename'){
     const name=String(f.name||'').trim();
     if(!name||name.length>150)err='Nom invalide (150 caractères maximum).';
     else{await run('UPDATE goals SET name=? WHERE id=?',name,g.id);return go(p)}
    }else{
     const k=u.email,n=(await one('SELECT c,at FROM tries WHERE email=?',k))||{c:0,at:Date.now()};
     if(Date.now()-n.at>9e5){n.c=0;n.at=Date.now()}
     if(n.c>=5)return send(429,'Trop de tentatives, réessayez dans 15 minutes.');
     if(!check(f.password||'',u.pass)){await run('REPLACE INTO tries VALUES(?,?,?)',k,n.c+1,n.at);err='Suppression refusée : mot de passe incorrect.'}
     else if(String(f.confirm||'').trim()!==g.name.trim())err='Suppression refusée : le nom saisi ne correspond pas.';
     else{await run('DELETE FROM tries WHERE email=?',k);await run('UPDATE goals SET deleted=1 WHERE id=?',g.id);return go('/')}
    }
   }
   if(post&&f.add){if(!u.admin||!g.grp)return send(403,'Interdit');await run('INSERT IGNORE INTO members VALUES(?,?)',g.id,Number(f.add));return go(p)}
   if(post&&!f.action){
    const amount=Number(f.amount);
    if(!isMember||!Number.isInteger(amount)||amount<100)return send(400,'Dépôt refusé (minimum 100 XOF).');
    if(!E.FEDAPAY_SECRET_KEY)return send(503,'Paiement indisponible : FEDAPAY_SECRET_KEY n’est pas configurée. Aucun montant débité.');
    const {insertId:id}=(await run("INSERT INTO tx(goal,uid,amount,status) VALUES(?,?,?,'pending')",g.id,u.id,amount));
    const [first,...last]=u.name.split(' ');
    let t,pay;
    try{
    t=await Transaction.create({description:'Épargne '+g.name,amount,currency:{iso:'XOF'},callback_url:`${URL_}/retour?tx=${id}`,customer:{firstname:first,lastname:last.join(' ')||first,email:u.email}});
    await run('UPDATE tx SET feda=? WHERE id=?',String(t.id),id);
    pay=await t.generateToken();
    }catch(e){
     console.error('FedaPay',e.message);
     await run("UPDATE tx SET status='canceled' WHERE id=? AND status='pending'",id);
     return send(502,'FedaPay n’a pas pu ouvrir le paiement. Réessayez plus tard.');
    }
    return go(pay.url);
   }
   const who=await q("SELECT u.name,COALESCE(SUM(t.amount),0) s FROM members m JOIN users u ON u.id=m.uid LEFT JOIN tx t ON t.goal=m.goal AND t.uid=u.id AND t.status='approved' WHERE m.goal=? GROUP BY u.id",g.id);
   const manage=canManage?`<div class=c><h2>Renommer</h2>${form(p,'<input type=hidden name=action value=rename>'+inp('name','Nouveau nom','text',`maxlength=150 value="${h(g.name)}"`),'Renommer')}</div><div class=c><h2 class=danger>Supprimer</h2><p>${g.grp?'Le groupe':'L’épargne'} « <b>${h(g.name)}</b> » contient <b>${F(await total(g.id))}</b> confirmés. La suppression ne rembourse rien. Les transactions restent dans l’historique.</p>${form(p,'<input type=hidden name=action value=delete>'+inp('confirm','Saisissez le nom exact','text','autocomplete=off')+inp('password','Votre mot de passe','password','autocomplete=current-password'),'Supprimer définitivement')}</div>`:'';
   return send(err?400:200,page(u,g.name,(err?`<div class="c danger">${h(err)}</div>`:'')+await card(g)+`<div class=c><h2>Contributions (part de chacun)</h2><table>${who.map(w=>`<tr><td>${h(w.name)}<td>${F(w.s)}`).join('')}</table></div>${isMember?`<div class=c>${form(p,inp('amount','Montant (XOF)','number','min=100'),'Déposer avec FedaPay')}</div>`:''}${u.admin&&g.grp?`<div class=c>${form(p,`<select name=add>${(await q('SELECT id,name FROM users WHERE active=1')).map(x=>`<option value=${x.id}>${h(x.name)}`).join('')}</select>`,'Ajouter au groupe')}</div>`:''}`+manage));
  }
  if(p=='/retour'){const t=await one('SELECT * FROM tx WHERE id=?',Number(url.searchParams.get('tx')));if(t&&(u.admin||t.uid==u.id))await sync(t);return go('/transactions')}
  if(p=='/transactions')return send(200,page(u,'Transactions',table(await txs(u))));
  if(p=='/export.csv'){
   const cell=v=>`"${String(v??'').replace(/^[=+\-@]/,"'$&").replace(/"/g,'""')}"`;
   const list=await txs(u);const rows=[['Membre','Épargne','Montant','Date','Statut','Référence FedaPay'],...list.map(t=>[t.who,t.goalname,t.amount,t.created,STAT[t.status]||t.status,t.feda])];
   return send(200,'\ufeff'+rows.map(r=>r.map(cell).join(';')).join('\n'),'text/csv',{'content-disposition':'attachment; filename=cagnotte.csv'});
  }
  if(p=='/membres'&&u.admin){
   let msg='';
   if(post&&f.toggle)await run('UPDATE users SET active=1-active WHERE id=? AND admin=0',Number(f.toggle));
   else if(post){const code=rnd();try{await run('INSERT INTO users(name,email,invite) VALUES(?,?,?)',f.name,f.email.toLowerCase(),sha(code));msg=`<div class=c>Envoyez ce lien (affiché une seule fois) :<br>${h(URL_)}/invitation?code=${code}</div>`}catch{msg='<p>Cet email existe déjà.</p>'}}
   return send(200,page(u,'Membres',msg+`<div class=c>${form(p,inp('name','Nom')+inp('email','Email','email'),'Inviter')}</div>`+(await q('SELECT * FROM users WHERE admin=0')).map(x=>`<div class=c>${h(x.name)}, ${h(x.email)}${form(p,`<input type=hidden name=toggle value=${x.id}>`,x.active?'Désactiver':'Réactiver')}</div>`).join('')));
  }
  send(404,'Page introuvable');
 }catch(e){console.error(e.code||'',e.message);if(!res.headersSent)send(500,e.message.startsWith('CONFIG: ')?'Configuration incomplète. '+e.message.slice(8):'Une erreur est survenue (paiement ou serveur). Vérifiez vos transactions.')}
};

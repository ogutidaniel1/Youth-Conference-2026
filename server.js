// Youth Ignite – M-Pesa instalments + ticket backend (no dependencies, Node 18+)
const http=require('http'),fs=require('fs'),crypto=require('crypto');
const E=process.env;
const BASE=(E.MPESA_ENV==='production')?'https://api.safaricom.co.ke':'https://sandbox.safaricom.co.ke';
const TOTAL=500, MIN=Number(E.MIN_INSTALMENT||50), PORT=E.PORT||3000, DB=E.DB_FILE||'db.json';
for(const k of ['MPESA_KEY','MPESA_SECRET','MPESA_SHORTCODE','MPESA_PASSKEY','PUBLIC_URL']) if(!E[k]){console.error('Missing env var '+k);process.exit(1)}
let db={regs:{},checkouts:{}};
try{db=JSON.parse(fs.readFileSync(DB,'utf8'))}catch{}
const save=()=>{fs.writeFileSync(DB+'.tmp',JSON.stringify(db));fs.renameSync(DB+'.tmp',DB)};
const cors=r=>{r.setHeader('Access-Control-Allow-Origin',E.ALLOW_ORIGIN||'*');r.setHeader('Access-Control-Allow-Headers','Content-Type');r.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS')};
const send=(r,c,o)=>{cors(r);r.writeHead(c,{'Content-Type':'application/json'});r.end(JSON.stringify(o))};
const body=q=>new Promise((ok,no)=>{let d='';q.on('data',c=>{d+=c;if(d.length>20000){q.destroy();no()}});q.on('end',()=>{try{ok(JSON.parse(d||'{}'))}catch{no()}})});
const msisdn=p=>{p=String(p||'').replace(/\D/g,'');if(/^0[17]\d{8}$/.test(p))return '254'+p.slice(1);if(/^254[17]\d{8}$/.test(p))return p;return null};
const last9=p=>String(p||'').replace(/\D/g,'').slice(-9);
const newRef=()=>{const A='ABCDEFGHJKMNPQRSTUVWXYZ23456789';let s='';for(const b of crypto.randomBytes(6))s+=A[b%A.length];return 'YI26-'+s};
const paidOf=r=>r.payments.reduce((a,p)=>a+p.amount,0);
const summary=r=>{const paid=paidOf(r);return{ref:r.ref,name:r.name,church:r.church,paid,balance:TOTAL-paid,total:TOTAL,complete:paid>=TOTAL,payments:r.payments.map(p=>({amount:p.amount,receipt:p.receipt,time:p.time}))}};
async function token(){const r=await fetch(BASE+'/oauth/v1/generate?grant_type=client_credentials',{headers:{Authorization:'Basic '+Buffer.from(E.MPESA_KEY+':'+E.MPESA_SECRET).toString('base64')}});if(!r.ok)throw new Error('auth '+r.status);return (await r.json()).access_token}
const stamp=()=>new Date(Date.now()+3*3600e3).toISOString().replace(/[-:T]/g,'').slice(0,14);
http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://x');
  if(req.method==='OPTIONS'){cors(res);res.writeHead(204);return res.end()}
  try{
    if(req.method==='POST'&&u.pathname==='/api/pay'){
      const b=await body(req),phone=msisdn(b.mpesaPhone),amt=Math.floor(Number(b.amount));
      let reg;
      if(b.ref){reg=db.regs[b.ref];if(!reg||last9(reg.phone)!==last9(b.phone))return send(res,404,{error:'We could not find that registration. Check the reference and phone number.'})}
      else{
        if(!b.name||!b.church||!b.phone)return send(res,400,{error:'Please complete the registration form first.'});
        const {mpesaPhone,amount,ref,...info}=b;
        reg={ref:newRef(),created:new Date().toISOString(),...info,payments:[]};
      }
      const bal=TOTAL-paidOf(reg);
      if(bal<=0)return send(res,400,{error:'This registration is already fully paid.'});
      if(!phone)return send(res,400,{error:'Enter a valid Safaricom number, e.g. 0712345678.'});
      if(!(amt>=Math.min(MIN,bal)&&amt<=bal))return send(res,400,{error:'Enter an amount from KSh '+Math.min(MIN,bal)+' to KSh '+bal+'.'});
      const ts=stamp();
      const r=await fetch(BASE+'/mpesa/stkpush/v1/processrequest',{method:'POST',headers:{Authorization:'Bearer '+await token(),'Content-Type':'application/json'},body:JSON.stringify({
        BusinessShortCode:E.MPESA_SHORTCODE,Password:Buffer.from(E.MPESA_SHORTCODE+E.MPESA_PASSKEY+ts).toString('base64'),Timestamp:ts,
        TransactionType:E.MPESA_TXN_TYPE||'CustomerPayBillOnline',Amount:amt,PartyA:phone,PartyB:E.MPESA_SHORTCODE,PhoneNumber:phone,
        CallBackURL:E.PUBLIC_URL.replace(/\/$/,'')+'/api/callback',AccountReference:reg.ref,TransactionDesc:'Youth Conference'})});
      const j=await r.json();
      if(j.ResponseCode!=='0')return send(res,502,{error:j.errorMessage||j.ResponseDescription||'Could not start payment.'});
      db.regs[reg.ref]=reg;db.checkouts[j.CheckoutRequestID]={ref:reg.ref,amount:amt,status:'pending'};save();
      return send(res,200,{id:j.CheckoutRequestID,ref:reg.ref});
    }
    if(req.method==='POST'&&u.pathname==='/api/callback'){
      const c=((await body(req)).Body||{}).stkCallback||{},co=db.checkouts[c.CheckoutRequestID];
      if(co&&co.status==='pending'){
        if(c.ResultCode===0){
          const it=Object.fromEntries(((c.CallbackMetadata||{}).Item||[]).map(i=>[i.Name,i.Value]));
          co.status='paid';co.receipt=it.MpesaReceiptNumber;
          db.regs[co.ref].payments.push({amount:Number(it.Amount)||co.amount,receipt:co.receipt,time:new Date().toISOString(),from:it.PhoneNumber});
        }else{co.status='failed';co.msg=c.ResultDesc}
        save();
      }
      return send(res,200,{ResultCode:0,ResultDesc:'Accepted'});
    }
    if(req.method==='GET'&&u.pathname==='/api/status'){
      const co=db.checkouts[u.searchParams.get('id')];if(!co)return send(res,404,{error:'Unknown payment'});
      return send(res,200,{status:co.status,receipt:co.receipt,msg:co.msg,...summary(db.regs[co.ref])});
    }
    if(req.method==='GET'&&u.pathname==='/api/lookup'){
      const reg=db.regs[(u.searchParams.get('ref')||'').trim().toUpperCase()];
      if(!reg||last9(reg.phone)!==last9(u.searchParams.get('phone')))return send(res,404,{error:'We could not find that registration. Check the reference and phone number.'});
      return send(res,200,summary(reg));
    }
    if(req.method==='GET'&&u.pathname==='/api/verify'){ // for scanning tickets at the gate
      const reg=db.regs[(u.searchParams.get('ref')||'').toUpperCase()],ok=!!reg&&paidOf(reg)>=TOTAL;
      return send(res,200,ok?{valid:true,name:reg.name,church:reg.church}:{valid:false});
    }
    send(res,404,{error:'Not found'});
  }catch(e){console.error(e.message);send(res,500,{error:'Server error. Please try again.'})}
}).listen(PORT,()=>console.log('M-Pesa server on '+PORT+' ('+BASE+')'));

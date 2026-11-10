'use strict';
const assert=require('assert');
const http=require('http');
const {GatewayOutboundConfirmations,bodySha256,sendConfirmedBody}=require('../dist/main/outbound-confirmation');
async function main(){
  const received=[];
  const server=http.createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{received.push(body);res.end('ok');});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  const send=body=>new Promise((resolve,reject)=>{const req=http.request(url,{method:'POST'},res=>{res.resume();res.on('end',()=>resolve('ok'));});req.on('error',reject);req.end(body);});
  const request={label:'synthetic',model:'synthetic',target:url,body:'{"messages":[{"role":"user","content":"synthetic"}]}'};
  request.bodySha256=bodySha256(request.body);
  let now=0;const guard=new GatewayOutboundConfirmations(()=>now);
  if(process.argv.includes('--restore-auto-send')) guard.consume=()=>({requests:[request],confirmedAt:new Date(now).toISOString()});
  const input={payload:{synthetic:true},models:[{model:'synthetic'}]};
  async function dispatch(approval,changed=input,body=request.body){
    const accepted=guard.consume(1,approval?.token,changed,approval?.hashes);
    return sendConfirmedBody(body,accepted.requests[0].bodySha256,send);
  }
  try{
    await dispatch(null).catch(()=>{});
    assert.equal(received.length,0,'T8_UNCONFIRMED_ZERO_HTTP_REQUESTS');
    console.log('PASS T8_UNCONFIRMED_ZERO_HTTP_REQUESTS');
    const p=guard.prepare(1,input,[request]);
    await dispatch({token:p.token,hashes:[request.bodySha256]});
    assert.equal(received.length,1);assert.equal(bodySha256(received[0]),p.requests[0].bodySha256,'T8_SENT_BODY_MATCHES_PREVIEW_HASH');
    await assert.rejects(()=>dispatch({token:p.token,hashes:[request.bodySha256]}));
    console.log('PASS T8_SENT_BODY_MATCHES_PREVIEW_HASH; T8_SINGLE_USE');
    const q=guard.prepare(1,input,[request]);
    await assert.rejects(()=>dispatch({token:q.token,hashes:[request.bodySha256]},input,request.body+' '));
    assert.equal(received.length,1,'T8_TAMPERED_BODY_REFUSED');
    const r=guard.prepare(1,input,[request]);
    await assert.rejects(()=>dispatch({token:r.token,hashes:[request.bodySha256]},{...input,models:[{model:'other'}]}));
    const s=guard.prepare(1,input,[request]);now=600001;
    await assert.rejects(()=>dispatch({token:s.token,hashes:[request.bodySha256]}));
    assert.equal(received.length,1);
    console.log('PASS T8_TAMPERED_BODY_REFUSED; T8_MODEL_CHANGE_REFUSED; T8_EXPIRED_REFUSED');
  } finally {await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

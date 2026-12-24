#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
umask 077
read -rsp 'Client ID: ' CHZZK_CLIENT_ID
echo
read -rsp 'Client Secret: ' CHZZK_CLIENT_SECRET
echo
export CHZZK_CLIENT_ID CHZZK_CLIENT_SECRET
node --input-type=module <<'JS'
import fs from 'node:fs';
const id=process.env.CHZZK_CLIENT_ID, secret=process.env.CHZZK_CLIENT_SECRET;
if(![id,secret].every(v=>v && /^[\x21-\x7e]+$/.test(v) && !/['\\]/.test(v))){
  console.error('키 형식 오류');process.exit(1);
}
try {
  const result=await fetch('https://openapi.chzzk.naver.com/open/v1/lives?size=1',{
    headers:{'Client-Id':id,'Client-Secret':secret,'Content-Type':'application/json'},
    signal:AbortSignal.timeout(15000),redirect:'error'});
  if(!result.ok){console.error('공식 API HTTP',result.status);process.exit(1);}
  if(!Array.isArray((await result.json()).content?.data)) throw Error();
} catch(e){console.error('공식 API 연결 또는 응답 오류',e.cause?.code||e.name);process.exit(1);}
const previous=fs.existsSync('.env')?fs.readFileSync('.env','utf8'):'';
const lines=previous.split(/\r?\n/).filter(l=>!/^\s*(?:export\s+)?CHZZK_CLIENT_(ID|SECRET)\s*=/.test(l));
lines.push("CHZZK_CLIENT_ID='"+id+"'","CHZZK_CLIENT_SECRET='"+secret+"'","");
const tmp='.env.chzzk-'+process.pid;
fs.writeFileSync(tmp,lines.join('\n'),{mode:0o600,flag:'wx'});
fs.renameSync(tmp,'.env');
console.log('공식 라이브 API 인증 성공. 키 저장 완료.');
JS

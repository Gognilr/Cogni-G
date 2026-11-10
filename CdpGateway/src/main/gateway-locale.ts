import fs from 'fs';
import path from 'path';
const dictionary=JSON.parse(fs.readFileSync(path.join(__dirname,'../../src/renderer/locales/en.json'),'utf8')) as Record<string,string>;
const terms=Object.keys(dictionary).sort((a,b)=>b.length-a.length);
let language:'zh'|'en'='zh';
export function setGatewayLanguage(value:unknown): void {if(value!=='zh' && value!=='en')throw new Error('Invalid language');language=value;}
export function gatewayDictionary(): Record<string,string> {return {...dictionary};}
export function gatewayText(value: unknown): string {
  const original=String(value ?? '');
  if(language==='zh')return original;
  // 单次按最长词匹配；替换文本不会再被另一个短词二次改写。
  return original.replace(/[\u3400-\u9fff]+/g,run=>{
    let out='',offset=0;
    while(offset<run.length){const term=terms.find(key=>run.startsWith(key,offset));if(term){out+=(/[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(dictionary[term])?' ':'')+dictionary[term];offset+=term.length;}else{out+=run[offset++];}}
    return out;
  });
}

(function(){
  'use strict';
  var language=localStorage.getItem('gw_language')==='en'?'en':'zh';
  var dictionary={},terms=[],originals=new WeakMap(),attributes=new WeakMap();
  function translate(text){
    if(language!=='en')return text;
    var raw=String(text);
    var chunk=raw.trim();
    if(Object.hasOwn(dictionary,chunk)) return raw.replace(chunk,dictionary[chunk]);
    return raw.replace(/[\u3400-\u9fff]+/g,function(run){
      var out='',offset=0;
      while(offset<run.length){var term=terms.find(function(key){return run.indexOf(key,offset)===offset;});if(term){out+=(/[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(dictionary[term])?' ':'')+dictionary[term];offset+=term.length;}else out+=run[offset++];}
      return out;
    });
  }
  window.gwTranslate=translate;
  function excluded(element){return element && element.closest('[data-gw-user],script,style,code,pre');}
  function apply(){
    if(!document.body)return;
    var walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()){
      var node=walker.currentNode;if(excluded(node.parentElement))continue;
      var known=originals.get(node);
      if(!known || known.output!==node.nodeValue)known={original:node.nodeValue,output:null};
      var output=translate(known.original);known.output=output;originals.set(node,known);
      if(node.nodeValue!==output)node.nodeValue=output;
    }
    document.querySelectorAll('[title],[placeholder],[aria-label]').forEach(function(el){
      if(excluded(el))return;var saved=attributes.get(el)||{};
      ['title','placeholder','aria-label'].forEach(function(attr){if(!el.hasAttribute(attr))return;var current=el.getAttribute(attr),known=saved[attr];if(!known || current!==known.output)known={original:current};known.output=translate(known.original);saved[attr]=known;if(current!==known.output)el.setAttribute(attr,known.output);});attributes.set(el,saved);
    });
    document.documentElement.lang=language==='en'?'en':'zh-CN';
    document.title=translate('工智策 · 外发网关');
  }
  window.gatewayApplyLanguage=apply;
  window.gatewaySetLanguage=async function(value){
    language=value==='en'?'en':'zh';localStorage.setItem('gw_language',language);
    try { await window.api.locale.setLanguage(language); } catch (_) { /* 本地界面设置仍可恢复。 */ }
    apply();
  };
  document.addEventListener('DOMContentLoaded',async function(){
    try {
      dictionary=await window.api.locale.dictionary()||{};
      terms=Object.keys(dictionary).sort(function(a,b){return b.length-a.length;});
      await window.api.locale.setLanguage(language);
    } catch (_) { dictionary={};terms=[]; }
    var select=document.getElementById('gwLanguage');select.value=language;select.addEventListener('change',function(){window.gatewaySetLanguage(select.value);});
    new MutationObserver(apply).observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['title','placeholder','aria-label']});apply();
  });
})();

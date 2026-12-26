import type { CellValue, ParsedFile } from './types';
import { csvRows } from './csv-rows';
import { DEFAULT_IMPORT_MAX_COLUMNS, DEFAULT_IMPORT_MAX_ROWS, IMPORT_BUDGET, parseStrictFiniteNumber } from './shared';
import { sha256OfFile, type TimeSeriesRecipe } from './read-recipe';

const fail=(code:string,message:string):never=>{throw Object.assign(new Error(message),{errorCode:code});};

/** Server-derived logical columns, bounded by the same tag/cell/row limits as wide files. */
export async function collectLongTableEvidence(parsed:ParsedFile,recipe:TimeSeriesRecipe):Promise<{
  headers:string[];
  columns:Array<{raw_tag:string;source_unit:null;sample_values:Array<string|number|null>}>;
}> {
  const tags=new Map<string,Array<string|number|null>>();
  const rows:AsyncIterable<CellValue[]>=parsed.kind==='csv'
    ? csvRows(parsed.filePath,parsed.encoding ?? 'utf8',recipe.delimiter ?? parsed.delimiter)
    : (async function*(){if(parsed.truncated)fail('IMPORT_ROW_LIMIT','长表超过读取上限，无法完整识别行内位号');yield* parsed.rows;})();
  const started=Date.now();let rowIndex=0,dataRows=0;
  for await(const row of rows){
    if(rowIndex++<recipe.dataStartIndex)continue;
    if(++dataRows>DEFAULT_IMPORT_MAX_ROWS-1)fail('IMPORT_ROW_LIMIT','长表超过单文件数据行数上限');
    if(Date.now()-started>IMPORT_BUDGET.maxStreamMillis)fail('IMPORT_TIMEOUT','长表识别超时，请拆分文件后重试');
    if(row.length!==3)fail('IMPORT_LAYOUT_AMBIGUOUS',`第 ${rowIndex} 行不是时间、位号、数值三列，无法安全判定长表布局`);
    const tag=String(row[1]??'').trim();
    if(!tag)continue; // The import reader reports empty tags as rejected rows; they do not become invented columns.
    if(tag.length>256)fail('IMPORT_TAG_TOO_LONG',`第 ${rowIndex} 行位号超过长度上限`);
    if(!tags.has(tag)){
      if(tags.size>=DEFAULT_IMPORT_MAX_COLUMNS)fail('TOO_MANY_COLUMNS','长表中的不同位号数超过安全上限');
      tags.set(tag,[]);
    }
    const samples=tags.get(tag)!;
    if(samples.length<8){const value=parseStrictFiniteNumber(row[2]);if(value!==null)samples.push(value);}
  }
  if(!tags.size)fail('IMPORT_LAYOUT_AMBIGUOUS','长表没有可识别的行内位号，请核对时间、位号、数值三列');
  if(sha256OfFile(parsed.filePath)!==parsed.sha256)fail('IMPORT_FILE_CHANGED','识别位号期间文件发生变化，请重新选择文件');
  const headers=[...tags.keys()].sort((a,b)=>a<b?-1:a>b?1:0);
  return {headers,columns:headers.map(raw_tag=>({raw_tag,source_unit:null,sample_values:tags.get(raw_tag)!}))};
}

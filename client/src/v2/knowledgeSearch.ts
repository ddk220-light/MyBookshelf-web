import {isContentSourceRetired} from '../../../shared/content-source-availability.mjs';
import {contentApi} from './contentApi';
import {get,PublicApiError} from './api';
import type {ContentKind,ContentPage} from './contentTypes';
export type KnowledgeSource={id:string;name:string;scope:string;kinds:ContentKind[];languages:string[];enabled:boolean;mode:'live'|'snapshot';reason?:string};
export async function knowledgeSources(signal:AbortSignal):Promise<KnowledgeSource[]>{
  let data:{sources?:unknown};
  try{data=await get<{sources?:unknown}>('/content/sources',signal);}
  catch(error){if(error instanceof DOMException&&error.name==='AbortError')throw error;throw new PublicApiError({message:'The source list could not be loaded. Please try again.'});}
  if(!Array.isArray(data.sources))throw new PublicApiError();return (data.sources as KnowledgeSource[]).filter(source=>!isContentSourceRetired(source.id));
}
export type KnowledgeFilters={query:string;kind?:ContentKind;language?:string;includeUnclear?:boolean};
export function searchKnowledgeSource(source:KnowledgeSource,filters:KnowledgeFilters,signal:AbortSignal,cursor?:string):Promise<ContentPage>{
  return contentApi.search(filters.query,filters.kind?[filters.kind]:source.kinds,{sourceIds:[source.id],includeUnclear:filters.includeUnclear===true,limit:6,...filters.language?{languages:[filters.language]}:{},...cursor?{cursor}:{}},signal);
}
// Bounded fan-out in the browser; each API call has one provider and its own
// signed continuation. Failures cannot discard another source's results.
export async function runKnowledgeSearch(sources:KnowledgeSource[],filters:KnowledgeFilters,signal:AbortSignal,onResult:(id:string,page?:ContentPage,error?:PublicApiError)=>void,search=searchKnowledgeSource){
  let cursor=0;
  async function worker(){while(!signal.aborted){const source=sources[cursor++];if(!source)return;
    try{const page=await search(source,filters,signal);if(!signal.aborted)onResult(source.id,page);}
    catch(error){if(!signal.aborted)onResult(source.id,undefined,error instanceof PublicApiError?error:new PublicApiError({message:'This source could not answer. Other results are still available.'}));}
  }}
  await Promise.all(Array.from({length:Math.min(3,sources.length)},worker));
}

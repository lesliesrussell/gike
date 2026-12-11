// Read-only check of this user's public posts; never reads credentials.
import {Pubky} from '@synonymdev/pubky';
const owner='i5e63c8kwud5o43yewe4yk46g96ohnyqay1qhfzqtmbujyquyfmy';
const storage=new Pubky().publicStorage;
try{for(const root of ['/pub/pubky.app/posts/','/pub/social/v1/posts/']){
 let urls:string[];try{urls=await storage.list(`pubky://${owner}${root}` as any,null,true,5,false);}catch(error){if((error as any)?.data?.statusCode===404){console.log(JSON.stringify({root,empty:true}));continue;}throw error;}
 for(const url of urls){try{console.log(JSON.stringify({url,post:await storage.getJson(url as any)}));}catch{console.log(JSON.stringify({url,unreadable:true}));}}
}}finally{storage.free();}

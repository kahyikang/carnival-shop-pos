import {createServer} from 'node:http';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createLocalDatabase,rpcDefinitions} from './local-database.mjs';
import {createPreviewServer} from './serve.mjs';

export async function createLocalPreview({port=0}={}){
  const database=await createLocalDatabase({seed:true});
  const staticHandler=createPreviewServer().listeners('request')[0];
  let base,closed=false;
  // Test-only fault injection is a Node callback, never a remotely callable route.
  const faults={afterRpc:null};
  const server=createServer(async(request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1');
    if(url.pathname==='/config.js'){
      response.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'});
      response.end('window.POS_CONFIG='+JSON.stringify({supabaseUrl:base,publishableKey:'local-fictional-only',localTest:true})+';');return;
    }
    if(!url.pathname.startsWith('/rest/v1/rpc/')){staticHandler(request,response);return;}
    response.setHeader('Content-Type','application/json; charset=utf-8');response.setHeader('Cache-Control','no-store');
    if(request.method!=='POST'){response.writeHead(405).end(JSON.stringify({message:'POST required'}));return;}
    if(request.headers.apikey!=='local-fictional-only'){response.writeHead(401).end(JSON.stringify({message:'Local preview key required'}));return;}
    const name=url.pathname.split('/').pop();
    if(!Object.hasOwn(rpcDefinitions,name)){response.writeHead(404).end(JSON.stringify({message:'Unknown local RPC'}));return;}
    try{
      let raw='';for await(const chunk of request){raw+=chunk;if(raw.length>500000)throw Error('Request is too large');}
      const args=JSON.parse(raw),result=await database.rpc(name,args);
      if(faults.afterRpc&&await faults.afterRpc({name,args,result,request,response}))return;
      response.writeHead(200).end(JSON.stringify(result));
    }catch(error){response.writeHead(error.code==='P0001'?400:400).end(JSON.stringify({code:error.code||'P0001',message:error.message}));}
  });
  try{server.listen(port,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;}
  catch(error){await database.close();throw error;}
  const close=async()=>{if(closed)return;closed=true;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await database.close();};
  return {server,base,database,faults,credentials:database.credentials,close};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const portArgument=process.argv.find(arg=>arg.startsWith('--port='));
  const port=portArgument?Number(portArgument.slice(7)):8002;
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Choose a port between 1 and 65535.');
  const preview=await createLocalPreview({port});
  console.log('FICTIONAL LOCAL DATABASE ONLY');console.log('POS: '+preview.base);console.log('Admin: '+preview.base+'/admin.html');
  console.log('Generated demo shop PIN: '+preview.credentials.shopPin);console.log('Generated demo administrator PIN: '+preview.credentials.adminPin);
  console.log('These temporary credentials and all fictional records are discarded when this preview stops.');
  let stopping=false;const stop=async()=>{if(stopping)return;stopping=true;await preview.close();process.exit(0)};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
}

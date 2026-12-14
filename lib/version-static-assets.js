'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {assetDigest,cacheablePublicAsset}=require('./static');

function versionStaticAssets(root, onlyAsset) {
  const digests=new Map();
  const references=/(\s(?:href|src)=(["'])(\/finance\?asset=|\/?))([\w.-]+\.(?:css|js))(?:(?:\?|&(?:amp;)?)v=[^"'#]*)?\2/g;
  for(const name of fs.readdirSync(root).filter(file=>file.endsWith('.html'))){
    const file=path.join(root,name);
    const source=fs.readFileSync(file,'utf8');
    const versioned=source.replace(references,(reference,prefix,quote,location,asset)=>{
      if((onlyAsset&&asset!==onlyAsset)||!cacheablePublicAsset(asset))return reference;
      if(!digests.has(asset))digests.set(asset,assetDigest(fs.readFileSync(path.join(root,asset))));
      const versionParam=location==='/finance?asset='?'&amp;v=':'?v=';
      return prefix+asset+versionParam+digests.get(asset)+quote;
    });
    if(versioned!==source)fs.writeFileSync(file,versioned);
  }
}

if(require.main===module)versionStaticAssets(path.resolve(__dirname,'..'),process.argv[2]);
module.exports={versionStaticAssets};

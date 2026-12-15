import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const url=new URL(process.env.APP_URL||'https://example.invalid');
if(url.protocol!=='https:'||url.href!==url.origin+'/'||url.hostname.endsWith('.invalid')||url.username||url.password)
  throw Error('Задайте APP_URL с HTTPS-адресом вашего сервера без пути');
const target=path.resolve(process.argv[2]||'mobile-build');
fs.mkdirSync(target);
const write=(file,data)=>fs.writeFileSync(path.join(target,file),data);
const change=(file,pattern,replacement)=>{
  const data=fs.readFileSync(path.join(target,file),'utf8');
  if(!data.includes(pattern)) throw Error(file);
  write(file,data.replace(pattern,replacement));
};
const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));
write('package.json',JSON.stringify({name:'ryadom-mobile',version:'1.0.0',private:true,
  dependencies:Object.fromEntries(Object.entries(pkg.dependencies).filter(([k])=>k.startsWith('@capacitor/')))},null,2));
write('capacitor.config.json',JSON.stringify({appId:'app.ryadom.market',appName:'Рядом',webDir:'www',
  server:{url:url.origin,cleartext:false,errorPath:'offline.html'},android:{allowMixedContent:false}},null,2));
fs.mkdirSync(path.join(target,'www'));
const offline='<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:18vh 10vw;font:18px system-ui"><h1>Рядом</h1><p>Нет соединения с сервером. Проверьте интернет.</p><a href="'+url.origin+'">Повторить</a>';
write('www/index.html',offline);
write('www/offline.html',offline);
const cap=(...args)=>execFileSync(process.execPath,[path.resolve('node_modules/@capacitor/cli/bin/capacitor'),...args],
  {cwd:target,stdio:'inherit',env:{...process.env,CAPACITOR_DISABLE_TELEMETRY:'1'}});
cap('add','android');
cap('add','ios');
change('android/app/src/main/AndroidManifest.xml','</manifest>',`<uses-permission android:name="android.permission.RECORD_AUDIO"/>
  <uses-permission android:name="android.permission.CAMERA"/>
  <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS"/>
  <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION"/>
  <uses-feature android:name="android.hardware.camera" android:required="false"/>
</manifest>`);
change('ios/App/App/Info.plist','<dict>',`<dict>
  <key>NSCameraUsageDescription</key><string>Для видео и фотографий объявления.</string>
  <key>NSMicrophoneUsageDescription</key><string>Для записи голосовых и видеосообщений.</string>
  <key>NSLocationWhenInUseUsageDescription</key><string>Для поиска объявлений поблизости.</string>`);
const icon=sharp('public/icon-512.png').flatten({background:'#344bcc'});
for(const [scale,size] of Object.entries({mdpi:48,hdpi:72,xhdpi:96,xxhdpi:144,xxxhdpi:192})) {
  for(const suffix of ['','_round','_foreground']) await icon.clone().resize(suffix==='_foreground'?size*2:size).toFile(path.join(target,'android/app/src/main/res/mipmap-'+scale,'ic_launcher'+suffix+'.png'));
}
const icons=path.join(target,'ios/App/App/Assets.xcassets/AppIcon.appiconset');
for(const name of fs.readdirSync(icons).filter(n=>n.endsWith('.png'))) await icon.clone().resize(1024).toFile(path.join(icons,name));
console.log('Проекты созданы в '+target);

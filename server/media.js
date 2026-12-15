import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const run=promisify(execFile);
let running=0;

export async function encodeClip(bytes,video,fail) {
  if(running>=2) fail(503,'Обработка занята. Попробуйте через минуту');
  const dir=await mkdtemp(join(tmpdir(),'ryadom-clip-'));
  running++;
  try {
    const input=join(dir,'input'), ext=video?'webm':'ogg', output=join(dir,'output.'+ext);
    await writeFile(input,bytes);
    const tracks=video
      ? ['-map','0:V:0','-map','0:a:0?','-vf',"fps=24,scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
         '-c:v','libvpx','-deadline','realtime','-cpu-used','6','-b:v','700k','-pix_fmt','yuv420p']
      : ['-map','0:a:0','-vn'];
    await run('ffmpeg',['-nostdin','-loglevel','error','-protocol_whitelist','file',
      '-format_whitelist','matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,ogg,mp3,wav','-threads','2','-i',input,
      '-map_metadata','-1','-map_chapters','-1','-t','60',...tracks,
      '-c:a','libopus','-ac','1','-b:a','48k','-threads','2',output],{timeout:45000,killSignal:'SIGKILL'});
    const data=await readFile(output);
    if(!data.length || data.length>12*1024*1024) throw Error();
    return {data,ext};
  } catch(err) {
    if(err.code==='ENOENT' && err.path==='ffmpeg') fail(503,'На сервере не установлен FFmpeg');
    fail(415,'Не удалось обработать запись. Проверьте формат и содержимое файла');
  } finally {
    running--;
    await rm(dir,{recursive:true,force:true});
  }
}

import { formatNumber, getLanguage, t } from '../i18n/runtime.js';
import { rankText } from '../ranking/messages.js';
import { makeShareText, shareOnX } from '../ranking/share.js';

const URL_FOR_GAME = 'https://chameleonjp-lab.github.io/ikagetto/';
const labels = {
  ja: ['結果画像を保存','Xの投稿画面を開く','閉じる','画像を準備中です。','保存した画像を投稿画面で添付してください。','画像は作成できませんでした。本文とURLは共有できます。'],
  en: ['Save result image','Open X composer','Close','Preparing the image.','Save the image and attach it in X.','The image could not be created. Text and link can still be shared.'],
  es: ['Guardar imagen','Abrir el editor de X','Cerrar','Preparando la imagen.','Guarda la imagen y adjúntala en X.','No se pudo crear la imagen. Puedes compartir el texto y el enlace.'],
  'pt-BR': ['Salvar a imagem','Abrir publicação no X','Fechar','Preparando a imagem.','Salve a imagem e anexe-a no X.','Não foi possível criar a imagem. Você ainda pode compartilhar o texto e o link.'],
  'zh-Hans': ['保存结果图片','打开 X 发帖页面','关闭','正在准备图片。','请保存图片，再到 X 的帖子里添加。','无法生成图片，仍可分享文字和链接。'],
  fr: ['Enregistrer l’image','Ouvrir le post sur X','Fermer','Préparation de l’image.','Enregistrez l’image puis joignez-la sur X.','Impossible de créer l’image. Le texte et le lien restent partageables.'],
  de: ['Ergebnisbild speichern','X-Beitragseditor öffnen','Schließen','Bild wird erstellt.','Das Bild speichern und in X anhängen.','Das Bild konnte nicht erstellt werden. Text und Link können weiterhin geteilt werden.'],
  ko: ['결과 이미지 저장','X 게시물 작성 열기','닫기','이미지를 준비하는 중입니다.','이미지를 저장한 뒤 X 게시물에 첨부하세요.','이미지를 만들지 못했습니다. 텍스트와 링크는 공유할 수 있습니다.'],
  ru: ['Сохранить изображение','Открыть редактор X','Закрыть','Изображение готовится.','Сохраните изображение и прикрепите его в X.','Не удалось создать изображение. Текстом и ссылкой можно поделиться.'],
  it: ['Salva l’immagine','Apri l’editor di X','Chiudi','Preparazione dell’immagine.','Salva l’immagine e allegala in X.','Impossibile creare l’immagine. Puoi condividere testo e collegamento.'],
  'zh-Hant': ['儲存結果圖片','開啟 X 貼文編輯器','關閉','正在準備圖片。','請儲存圖片，再到 X 的貼文中附加。','無法產生圖片，仍可分享文字和連結。'],
  id: ['Simpan gambar','Buka penulisan pos X','Tutup','Sedang menyiapkan gambar.','Simpan gambar lalu lampirkan di X.','Gambar gagal dibuat. Teks dan tautan masih dapat dibagikan.'],
  tr: ['Sonuç görselini kaydet','X gönderi ekranını aç','Kapat','Görsel hazırlanıyor.','Görseli kaydedip gönderiye ekle.','Görsel oluşturulamadı. Metin ve bağlantı paylaşılabilir.'],
  vi: ['Lưu ảnh kết quả','Mở trình soạn bài đăng X','Đóng','Đang chuẩn bị ảnh.','Lưu ảnh rồi đính kèm trong bài đăng X.','Không thể tạo ảnh. Vẫn có thể chia sẻ văn bản và liên kết.'],
  th: ['บันทึกภาพผลลัพธ์','เปิดหน้าสร้างโพสต์ X','ปิด','กำลังเตรียมภาพ','บันทึกภาพแล้วแนบในโพสต์','สร้างภาพไม่ได้ แต่ยังแชร์ข้อความและลิงก์ได้'],
};
const W = 920;
const text = (el) => el?.textContent?.trim() || '';

function snapshot(container, mode, result) {
  const fishing = mode === 'fishing';
  const card = container.querySelector(fishing ? '#fr-card' : '.mg-res-card');
  const rank = card?.querySelector(fishing ? '.fr-rank' : '.mg-res-rank');
  return {
    title: t('イカゲット'),
    mode: fishing ? rankText(mode) : text(card?.querySelector('.mg-step-badge')) || rankText(mode),
    rank: text(rank),
    rankColor: rank ? getComputedStyle(rank).color : '#ffd454',
    ribbon: text(card?.querySelector('.res-tier-ribbon')),
    accent: card ? getComputedStyle(card).borderTopColor : '#64b7dd',
    points: t('{0} 点', formatNumber(result.score)), // never read an animating score
    rankReceipt: text(container.querySelector('[data-result-position]')),
    playCount: text(container.querySelector('[data-result-play-count]')),
    comment: text(card?.querySelector('.fr-comment,.mg-res-comment')),
    sizeClass: fishing ? text(card?.querySelector('.fr-class:not([hidden])')) : '',
    ruler: fishing ? [...(card?.querySelectorAll('.fr-stats > div') || [])].map(el => [...el.children].map(text)) : [],
    steps: fishing ? [] : [...(card?.querySelectorAll('.mg-res-dots .mg-dot') || [])].map(el => el.classList.contains('ok')),
    fishing,
    locale: getLanguage(),
  };
}

function renderImage(fields, photo) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  const print = [], panels = [];
  let y = 78, shot = null;
  const font = (size, weight) => `${weight} ${size}px system-ui,-apple-system,"Noto Sans CJK JP",sans-serif`;
  const hasSegmenter = typeof Intl.Segmenter === 'function';
  const words = hasSegmenter ? new Intl.Segmenter(fields.locale,{granularity:'word'}) : null;
  const graphemes = hasSegmenter ? new Intl.Segmenter(fields.locale,{granularity:'grapheme'}) : null;
  function add(value, size, weight, ink, x, max) {
    if (!value) return;
    ctx.font = font(size,weight);
    if(size===28 && ctx.measureText(value).width > max && ctx.measureText(value).width <= max*1.13) {
      size=Math.floor(size*max/ctx.measureText(value).width);
      ctx.font=font(size,weight);
    }
    const segments = words ? [...words.segment(value)].map(x=>x.segment) : value.split(/(\s+)/u);
    const grouped=[];
    for(const s of segments){
      if(/^[、。，．！？!?…:;）)」』】]/u.test(s)&&grouped.length)grouped[grouped.length-1]+=s;
      else grouped.push(s);
    }
    let line='';
    const push=()=>{if(line.trim()){print.push([line.trim(),x,y,size,weight,ink]);y+=Math.ceil(size*1.35);}line='';};
    for(const token of grouped){
      const parts=ctx.measureText(token).width<=max?[token]:graphemes?[...graphemes.segment(token)].map(x=>x.segment):Array.from(token);
      for(const part of parts){
        if(line&&ctx.measureText(line+part).width>max)push();
        line+=line?part:part.trimStart();
      }
    }
    push();
  }
  const center = (s,size,weight,ink,max=740) => add(s,size,weight,ink,460,max);
  const start = y-24;
  center(fields.title,49,900,'#f0f7ff');
  y+=7; center(fields.mode,27,770,'#9ed8f7');
  y+=22; center(fields.ribbon,22,900,fields.rankColor);
  y+=3;
  let scoreSize=76;
  const gap=28;
  const measure=(value)=>ctx.measureText(value).width;
  for(;scoreSize>38;scoreSize--){
    ctx.font=font(scoreSize,900);
    if(measure(fields.rank)+gap+measure(fields.points)<=744)break;
  }
  ctx.font=font(scoreSize,900);
  const rankWidth=measure(fields.rank),pointsWidth=measure(fields.points);
  const scoreLeft=(W-rankWidth-gap-pointsWidth)/2;
  print.push([fields.rank,scoreLeft+rankWidth/2,y,scoreSize,900,fields.rankColor]);
  print.push([fields.points,scoreLeft+rankWidth+gap+pointsWidth/2,y,scoreSize,900,'#8de9ff']);
  y+=Math.ceil(scoreSize*1.35);
  y+=5; center(fields.sizeClass,34,900,'#ffe599');
  if (fields.ruler.length) {
    const rowTop=y+5;
    let bottom=rowTop;
    const col=240;
    for (const [i, [label, value]] of fields.ruler.entries()) {
      y=rowTop+12;
      const x=90+i*(col+10)+col/2;
      add(label,24,700,'#9dcae6',x,col-24);
      add(value,37,870,'#fff',x,col-24);
      bottom=Math.max(y+10,bottom);
    }
    for (const i of fields.ruler.keys()) panels.push([90+i*(col+10),rowTop,col,bottom-rowTop,16,'#0b2039','#245778']);
    y=bottom+10;
  }
  if (fields.steps.length) {
    y+=8;
    const pitch = Math.min(44, Math.floor(720/fields.steps.length));
    fields.steps.forEach((ok,i) => {
      const x = 460+(i-(fields.steps.length-1)/2)*pitch;
      panels.push([x-16,y,32,32,16,ok?'#194c46':'#522c38',ok?'#55dfb1':'#f6767c']);
      print.push([ok?'○':'×',x,y+3,22,850,ok?'#c2ffe2':'#ffd1d1']);
    });
    y+=45;
  }
  center([fields.rankReceipt,fields.playCount].filter(Boolean).join('  ·  '),22,670,'#a8d9f6',700);
  if (fields.comment) {y+=14; center(fields.comment,28,640,'#e8f5ff',704);}
  panels.unshift([64,start,792,y-start+18,22,'#102441',fields.accent]);
  if (photo) {
    y+=42;
    const scale=Math.min(746/photo.width,548/photo.height);
    const w=Math.round(photo.width*scale),h=Math.round(photo.height*scale);
    shot={x:(W-w)/2,y,w,h};
    panels.push([shot.x-7,shot.y-7,w+14,h+14,18,'#07172b',fields.accent]);
    y+=h;
  }
  canvas.width=W;canvas.height=y+54;
  const bg=ctx.createLinearGradient(0,0,0,canvas.height);
  bg.addColorStop(0,'#0a2947');bg.addColorStop(1,'#051226');
  ctx.fillStyle=bg;ctx.fillRect(0,0,W,canvas.height);
  const rounded=(x,y,w,h,r)=>{ctx.beginPath();ctx.roundRect(x,y,w,h,r);};
  for (const [x,y,w,h,r,fill,stroke] of panels) {
    rounded(x,y,w,h,r);ctx.fillStyle=fill;ctx.fill();
    if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=2;ctx.stroke();}
  }
  if(shot){
    ctx.save();rounded(shot.x,shot.y,shot.w,shot.h,11);ctx.clip();
    ctx.drawImage(photo,shot.x,shot.y,shot.w,shot.h);ctx.restore();
  }
  ctx.textAlign='center';ctx.textBaseline='top';
  for (const [value,x,y,size,weight,ink] of print) {
    ctx.font=font(size,weight);ctx.fillStyle=ink;ctx.fillText(value,x,y);
  }
  return canvas;
}

export class ResultShareImage {
  constructor(mode, container, shareButton) {
    this.mode=mode;this.container=container;this.shareButton=shareButton;this.version=0;
    if(!document.getElementById('ikagetto-result-share-style')){
      const style=document.createElement('style');
      style.id='ikagetto-result-share-style';
      style.textContent=`
        .ikagetto-image-options{position:fixed;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom));
          margin:auto;max-width:420px;z-index:49;pointer-events:auto;padding:14px;background:#07182e;
          border:1px solid #61bfe2;border-radius:14px;color:#e9f6ff;box-shadow:0 5px 24px #000;display:grid;gap:8px}
        .ikagetto-image-options[hidden],.ikagetto-image-options [hidden]{display:none!important}
        .ikagetto-image-options a,.ikagetto-image-options button{color:#edfbff;background:#173652;
          border:1px solid #5185a1;border-radius:8px;display:grid;place-items:center;text-align:center;
          min-height:44px;padding:5px 8px;font:inherit;cursor:pointer;text-decoration:none}
        .ikagetto-image-options p{font-size:13px;line-height:1.35;margin:0}`;
      document.head.append(style);
    }
    this.panel=document.createElement('section');
    this.panel.className='ikagetto-image-options';
    this.status=document.createElement('p');
    this.status.setAttribute('role','status');
    this.save=document.createElement('a');
    this.save.download='ikagetto-result.png';
    this.post=document.createElement('a');
    this.post.target='_blank';this.post.rel='noopener noreferrer';
    this.close=document.createElement('button');this.close.type='button';
    this.close.addEventListener('click',()=>{this.panel.hidden=true;this.shareButton.focus({preventScroll:true});});
    this.panel.append(this.status,this.save,this.post,this.close);
    container.append(this.panel);
    this.clear();
  }

  clear() {
    this.version++;
    clearTimeout(this.delay);
    if(this.target)URL.revokeObjectURL(this.target);
    this.target=null;this.file=null;this.photo=null;this.result=null;this.fields=null;
    this.busy=false;this.building=false;this.refreshAfterShare=false;
    this.panel.hidden=true;this.save.hidden=true;this.save.removeAttribute('href');this.post.removeAttribute('href');
  }
  begin(result) { this.clear();this.result=result; }
  prepare(result) {
    if(this.result!==result)return;
    this.version++;
    clearTimeout(this.delay);
    if(this.target)URL.revokeObjectURL(this.target);
    this.target=null;this.file=null;this.busy=false;this.building=false;
    this.save.hidden=true;this.save.removeAttribute('href');
    this.fields=snapshot(this.container,this.mode,result);
    this.copy=makeShareText(this.mode,result,false);
    const words=labels[this.fields.locale]||labels.en;
    this.words=words;
    this.status.textContent=words[3];this.save.textContent=words[0];
    this.post.textContent=words[1];this.close.textContent=words[2];
    this.post.href=`https://twitter.com/intent/tweet?${new URLSearchParams({text:this.copy,url:URL_FOR_GAME})}`;
    if(this.photo)this.build();
    else this.delay=setTimeout(()=>this.build(),750);
  }

  captureFrame(source, band) {
    if(!this.result||this.photo||!source.width||!source.height)return;
    let x=0,y=0,w=source.width,h=source.height;
    if(band){
      y=Math.round(h*band[0]);h=Math.max(1,Math.round(h*band[1])-y);
    }else{
      const targetW=Math.min(w,h*1.45),targetH=Math.min(h,w*.94);
      x=(w-targetW)/2;y=(h-targetH)/2;w=targetW;h=targetH;
    }
    const photo=document.createElement('canvas');
    const factor=Math.min(1,960/w,660/h);
    photo.width=Math.max(1,Math.round(w*factor));
    photo.height=Math.max(1,Math.round(h*factor));
    try{
      const ctx=photo.getContext('2d');
      if(!ctx)return;
      ctx.drawImage(source,x,y,w,h,0,0,photo.width,photo.height);
      const sample=ctx.getImageData(Math.floor(photo.width/2),Math.floor(photo.height/2),1,1).data;
      if(!sample[3])return;
      this.photo=photo;
      if(this.fields&&!this.building){
        if(this.target){
          // A delayed WebGL frame upgrades a text-only image for future taps.
          if(!this.busy)this.prepare(this.result);
          else this.refreshAfterShare=true;
        }else{clearTimeout(this.delay);this.build();}
      }
    }catch{/* Preserve text and numeric results if canvas readback is unavailable. */}
  }

  build() {
    if(!this.fields||this.building||this.target)return;
    this.building=true;
    const version=this.version,fields=this.fields;
    const fail=()=>{if(version===this.version){this.building=false;this.status.textContent=this.words[5];}};
    Promise.resolve(document.fonts?.ready).then(()=>{
      if(version!==this.version)return;
      const photo=this.photo;
      try{
        renderImage(fields,photo).toBlob(blob=>{
          if(version!==this.version)return;
          this.building=false;
          if(!blob){fail();return;}
          // A real scene arrived while the text-only preview was encoding.
          if(!photo&&this.photo){this.build();return;}
          try{
            this.file=typeof File==='function'?new File([blob],this.save.download,{type:'image/png'}):null;
            this.target=URL.createObjectURL(blob);
            this.save.href=this.target;this.save.hidden=false;this.status.textContent=this.words[4];
          }catch{fail();}
        },'image/png');
      }catch{fail();}
    },fail);
  }

  share() {
    if(!this.result||this.busy)return;
    if(!this.target){this.panel.hidden=false;return;}
    const files=this.file?[this.file]:[];
    const payload={files,text:this.copy,url:URL_FOR_GAME};
    let native=false;
    try{native=!!this.file&&typeof navigator.share==='function'&&navigator.canShare?.({files})===true&&navigator.canShare(payload)===true;}catch{}
    if(!native){this.panel.hidden=false;this.save.click();shareOnX(this.mode,this.result);return;}
    const version=this.version;this.busy=true;
    const settle=(error)=>{
      if(version!==this.version)return;
      this.busy=false;
      if(error&&error.name!=='AbortError')this.panel.hidden=false;
      if(this.refreshAfterShare){this.refreshAfterShare=false;this.prepare(this.result);}
    };
    try{Promise.resolve(navigator.share(payload)).then(()=>settle(),settle);}catch(error){settle(error);}
  }
}

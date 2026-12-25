<script lang="ts">
  import { onMount } from 'svelte';
  import { markMade } from '../../lib/madePassword';
  import { randomIndex } from "../../lib/random";
  import { t } from '../../lib/t';
  import { acceptWeakBoard, checkRoomPassword, roomPasswordOk } from '../../lib/chatRoomSettings';
  import Field from '../ui/Field.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import Icon from '../Icon.svelte';
  import { suggestRoomName } from '../../lib/roomSuggestion';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import MyRooms from './MyRooms.svelte';
  import Modal from '../Modal.svelte';
  import Steps from '../ui/Steps.svelte';
  import AliasPicker from '../share/AliasPicker.svelte';
  import { newAlias, saveAlias, saveNickname } from '../../lib/alias';
  import { copyText } from '../../lib/clipboard';
  import { withRoomKey } from '../../lib/roomLinkKey';
  import { inviteText } from '../../lib/inviteText';
  import { handOffPassword } from '../../lib/roomVault';

  export let locale = 'en';
  export let dict: Record<string, string>;

  let setupOpen = false;
  let setupStep = 0;
  let alias = newAlias();
  let nick = '';
  let customRoomId = '';
  let password = '';
  let passwordRevealed = true;
  let attempted = false;
  let weakOk = false;

  const WORDS = 'able,acid,aged,area,army,away,baby,back,ball,band,bank,base,bath,bear,beat,bell,belt,best,bird,blow,blue,boat,body,bold,bone,book,born,boss,burn,busy,cafe,cage,cake,call,calm,came,camp,card,care,case,cash,cave,cell,chip,city,clan,clay,clip,club,coal,coat,code,coin,cold,come,cook,cool,cope,copy,core,cost,crew,crop,cure,cute,dale,dame,dare,dark,data,date,dawn,dead,deal,dear,debt,deck,deed,deep,deer,deny,desk,dial,dice,diet,dirt,dock,dome,done,door,dose,down,draw,drop,drum,dual,duck,duke,dull,dump,dune,dust,duty,each,earn,ease,east,easy,edge,epic,euro,even,ever,evil,exam,exit,face,fact,fade,fail,fair,fake,fall,fame,fare,farm,fast,fate,fear,feed,feel,feet,fell,file,fill,film,find,fine,fire,firm,fish,five,flag,flat,flew,flip,flow,foam,fold,folk,fond,food,fool,foot,fork,form,fort,four,free,from,fuel,full,fund,fury,fuse,gain,gale,game,gang,gave,gaze,gear,gene,gift,girl,give,glad,glow,glue,goat,gold,golf,gone,good,grab,gram,gray,grew,grid,grip,grow,gulf,gust,hack,half,hall,halt,hand,hang,hard,harm,hate,have,haze,head,heal,heap,hear,heat,heel,held,help,herb,here,hero,hide,high,hike,hill,hint,hire,hold,hole,holy,home,hood,hook,hope,horn,host,hour,huge,hull,hung,hunt,hurt,icon,idea,inch,info,into,iron,isle,item,jack,jail,jazz,jeep,jobs,join,joke,jump,jury,just,keen,keep,kept,kick,kill,kind,king,kiss,knee,knew,knot,know,lack,laid,lake,lamp,land,lane,last,late,lawn,lead,leaf,lean,left,lend,lens,life,lift,like,lime,line,link,lion,list,live,load,loan,lock,logo,lone,long,look,lord,lose,loss,lost,loud,love,luck,lump,lung,lure,made,mail,main,make,male,mall,mane,many,mark,mask,mass,mate,maze,meal,mean,meat,melt,memo,menu,mesh,mess,mild,mile,milk,mill,mind,mine,mint,miss,mode,mood,moon,more,most,move,much,must,myth,nail,name,navy,neat,neck,need,nest,news,next,nice,nine,node,none,noon,norm,nose,note,nude,nuts,oath,odds,okay,once,only,onto,open,oval,oven,over,pace,pack,page,paid,pain,pair,pale,palm,park,part,pass,past,path,peak,peel,peer,pine,pink,pipe,plan,play,plea,plot,plug,plus,poem,poet,pole,poll,pond,pool,poor,port,pose,post,pour,pray,prey,prop,pull,pump,pure,push,quit,quiz,race,rack,rage,raid,rail,rain,rang,rank,rare,rate,read,real,rear,reef,reel,rely,rent,rest,rice,rich,ride,rift,ring,riot,rise,risk,road,roam,rock,rode,role,roll,roof,room,root,rope,rose,ruin,rule,rush,sack,safe,sage,said,sake,sale,salt,same,sand,sang,save,seal,seed,seek,seem,seen,self,sell,semi,send,sent,shed,ship,shoe,shop,shot,show,shut,sick,side,sigh,sign,silk,sing,sink,site,size,skin,skip,slam,slap,slim,slip,slot,slow,snap,snow,soak,soar,sock,soft,soil,sold,sole,some,song,soon,sort,soul,sour,span,spec,sped,spin,spot,star,stay,stem,step,stir,stop,such,suit,sung,sure,surf,swan,swap,swim,sync,tail,take,tale,talk,tall,tank,tape,task,team,tear,tell,tend,tent,term,test,text,than,that,them,then,they,thin,this,thus,tick,tide,tidy,tied,tier,tile,till,time,tiny,tire,toad,told,toll,tomb,tone,took,tool,tops,tore,torn,toss,tour,town,trap,tray,tree,trek,trim,trio,trip,true,tube,tuck,tuna,tune,turf,turn,twin,type,ugly,undo,unit,upon,urge,used,user,vain,vale,vary,vast,veil,vein,vent,verb,very,vest,veto,vibe,vice,view,vine,visa,void,volt,vote,wade,wage,wait,wake,walk,wall,wand,want,ward,warm,warn,warp,wary,wash,wave,weak,wear,weed,week,well,went,were,west,what,when,whom,wide,wife,wild,will,wind,wine,wing,wink,wipe,wire,wise,wish,with,woke,wolf,wood,wool,word,wore,work,worm,worn,wrap,yard,yarn,yeah,year,yell,yoga,your,zeal,zero,zinc,zone,zoom'.split(',');

  function genRoomId(): string {
    const arr = crypto.getRandomValues(new Uint8Array(6));
    return Array.from(arr, b => b.toString(36).padStart(2, '0')).join('').slice(0, 8);
  }

  const DIACRITICS: Record<string, string> = {
    'á':'a','à':'a','â':'a','ä':'a','ã':'a','å':'a','ą':'a',
    'č':'c','ć':'c','ç':'c',
    'ď':'d','đ':'d',
    'é':'e','è':'e','ê':'e','ë':'e','ě':'e','ę':'e',
    'í':'i','ì':'i','î':'i','ï':'i',
    'ľ':'l','ĺ':'l','ł':'l',
    'ň':'n','ń':'n','ñ':'n',
    'ó':'o','ò':'o','ô':'o','ö':'o','õ':'o','ø':'o',
    'ř':'r','ŕ':'r',
    'š':'s','ś':'s','ß':'ss',
    'ť':'t','ţ':'t',
    'ú':'u','ù':'u','û':'u','ü':'u','ů':'u',
    'ý':'y','ÿ':'y',
    'ž':'z','ź':'z','ż':'z',
  };

  function stripDiacritics(s: string): string {
    return s.split('').map(c => DIACRITICS[c] || c).join('');
  }

  function sanitizeRoomId(input: string, final = false): string {
    let s = stripDiacritics(input.toLowerCase())
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
      .replace(/-+/g, '-')
      .slice(0, 48);
    if (final) s = s.replace(/^-|-$/g, '');
    return s;
  }

  function handleRoomIdInput() {
    customRoomId = sanitizeRoomId(customRoomId);
  }

  // A suggestion can happen to contain the board name, which the rules refuse.
  function genPassphrase(): string {
    let phrase = drawPassphrase();
    for (let tries = 0; tries < 20 && !roomPasswordOk(phrase, sanitizeRoomId(customRoomId, true)); tries++) phrase = drawPassphrase();
    return markMade(phrase);
  }

  function drawPassphrase(): string {
    const count = 8;
    const words: string[] = [];
    for (let i = 0; i < count; i++) {
      const idx = randomIndex(WORDS.length);
      const w = WORDS[idx];
      words.push(w.charAt(0).toUpperCase() + w.slice(1));
    }
    const numIdx = randomIndex(count);
    const num = randomIndex(90) + 10;
    words[numIdx] = (randomIndex(2)) ? `${num}${words[numIdx]}` : `${words[numIdx]}${num}`;
    return words.join('-');
  }
  let suggested = '';

  $: roomName = sanitizeRoomId(customRoomId.trim(), true);
  $: checks = checkRoomPassword(password, roomName);
  $: rules = [
    { ok: checks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: checks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: checks.strength, label: t(dict, 'common.passwordRuleStrength') },
    { ok: checks.distinct, label: t(dict, 'common.passwordRuleDistinct') },
  ];
  $: passwordError = attempted && !roomPasswordOk(password, roomName) && !(weakOk && password.trim()) ? t(dict, 'common.passwordWeak') : '';

  // Only in the browser: the page itself is built once and served to everyone.
  onMount(() => {
    password = suggested = genPassphrase();
    const name = new URLSearchParams(window.location.search).get('name');
    if (name) {
      customRoomId = sanitizeRoomId(name, true);
      setupOpen = true;
    } else if (!customRoomId) customRoomId = suggestRoomName();
  });

  function accessOk(): boolean {
    attempted = true;
    return roomPasswordOk(password, roomName) || !!(weakOk && password.trim());
  }

  async function createAndCopy() {
    customRoomId = roomName || genRoomId();
    saveAlias(customRoomId, alias);
    saveNickname(customRoomId, nick || null);
    await copyText(inviteText(dict, 'board', withRoomKey(`${location.origin}/whiteboard/${customRoomId}`, password.trim())));
    openBoard();
  }

  function openBoard() {
    customRoomId = roomName || customRoomId;
    if (password === suggested && !roomPasswordOk(password, roomName)) password = suggested = genPassphrase();
    attempted = true;
    const roomId = customRoomId || genRoomId();
    const strong = roomPasswordOk(password, roomId);
    if (!strong && !(weakOk && password.trim())) {
      setupStep = 0;
      setupOpen = true;
      return;
    }
    handOffPassword('whiteboard', roomId, password.trim());
    sessionStorage.setItem('whiteboard-share', roomId);
    if (!strong) acceptWeakBoard(sessionStorage, roomId);
    window.location.href = `${window.location.origin}/whiteboard/${roomId}`;
  }
</script>

<div class="stack text-left">
  <form class="quick-start" method="dialog" on:submit|preventDefault={openBoard}>
    <button class="btn btn-block" type="submit"><Icon name="presentation" />{t(dict, 'whiteboard.createRoom')}</button>
    <button class="btn-ghost btn-sm" type="button" on:click={() => { setupStep = 0; setupOpen = true; }}>{t(dict, 'common.setup.link')}</button>
  </form>
  <MyRooms {dict} {locale} kind="whiteboard" />
</div>

<Modal bind:open={setupOpen} {dict} title={t(dict, 'common.setup.open')} initialFocus=".wizard__next">
  <Steps
    {dict}
    level={3}
    bind:step={setupStep}
    steps={[
      { id: 'access', title: t(dict, 'common.setup.access.title'), sub: t(dict, 'common.setup.access.sub'), ready: true },
      { id: 'you', title: t(dict, 'common.setup.you.title'), sub: t(dict, 'common.setup.you.sub'), ready: true },
    ]}
    finishLabel={t(dict, 'common.setup.create')}
    check={(id) => id !== 'access' || accessOk()}
    onfinish={createAndCopy}
  >
    {#snippet children(id)}
      {#if id === 'access'}
          <Field label={t(dict, 'whiteboard.customRoomId')}>
            {#snippet children(control)}
              <input
                {...control}
                class="input"
                type="text"
                bind:value={customRoomId}
                on:input={handleRoomIdInput}
                placeholder={t(dict, 'whiteboard.customRoomIdPlaceholder')}
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                data-lpignore="true"
                data-1p-ignore
                data-bwignore="true"
              />
            {/snippet}
          </Field>
          <Field label={t(dict, 'whiteboard.password')} error={passwordError} required>
            {#snippet children(control)}
              <PassphraseField {dict} id={control.id} bind:value={password} bind:revealed={passwordRevealed} describedby={[control['aria-describedby'], 'wb-pass-rules'].filter(Boolean).join(' ')} invalid={!!passwordError} required generate={genPassphrase} />
            {/snippet}
            {#snippet below()}
              <PasswordChecklist id="wb-pass-rules" label={t(dict, 'common.passwordRules')} {rules} {dict} invalid={!!passwordError} filled={!!password.trim()} {password} bind:weakOk room />
            {/snippet}
          </Field>
      {:else}
        <AliasPicker {dict} bind:alias bind:nick />
      {/if}
    {/snippet}
  </Steps>
</Modal>

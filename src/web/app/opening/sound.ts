export const OPENING_VOLUME=.085;
const hz=(note:number)=>440*2**((note-69)/12);
const pentatonic=[52,54,56,59,61,64,66,68,71,73,76,78,80];
type Cue='down'|'up'|'key'|'space'|'grow'|'snap'|'glass'|'air'|'scatter'|'chord';

export function createOpeningSound(width:number) {
  const context=new AudioContext();
  try {
    const master=context.createGain();
    master.gain.value=OPENING_VOLUME;
    master.connect(context.destination);
    // Suspended contexts are silent under autoplay policies. Do not queue cues or listen for gestures.
    const noise=context.createBuffer(1,Math.ceil(context.sampleRate*.42),context.sampleRate);
    const data=noise.getChannelData(0);
    for (let i=0;i<data.length;i++) data[i]=Math.random()*2-1;
    const beat=.25;
    const origin=context.currentTime;
    let lastGlass=-1,lastKey=-1,lastClick=-1,closed=false;
    const cleanup=new Map<number,StereoPannerNode>();

    function output(x:number) {
      const panner=context.createStereoPanner();
      panner.pan.value=Math.min(.86,Math.max(-.86,(x/width-.5)*1.72));
      panner.connect(master);
      return panner;
    }
    function voice(source:AudioScheduledSourceNode,tone:AudioNode,target:StereoPannerNode,time:number,
      length:number,volume:number,attack=.003) {
      const gain=context.createGain();
      gain.gain.setValueAtTime(.0001,time);
      gain.gain.exponentialRampToValueAtTime(volume,time+attack);
      gain.gain.exponentialRampToValueAtTime(.0001,time+length);
      tone.connect(gain);
      gain.connect(target);
      source.onended=()=>{
        source.disconnect();
        if (tone!==source) tone.disconnect();
        gain.disconnect();
      };
      source.start(time);
      source.stop(time+length+.006);
    }
    function note(target:StereoPannerNode,time:number,length:number,freq:number,volume:number,
      type:OscillatorType='sine',fall=1,attack=.003) {
      const oscillator=context.createOscillator();
      oscillator.type=type;
      oscillator.frequency.setValueAtTime(freq,time);
      oscillator.frequency.exponentialRampToValueAtTime(freq*fall,time+length);
      voice(oscillator,oscillator,target,time,length,volume,attack);
    }
    function hiss(target:StereoPannerNode,time:number,length:number,from:number,to:number,volume:number,attack=.003) {
      const source=context.createBufferSource(),filter=context.createBiquadFilter();
      source.buffer=noise;
      filter.type='bandpass';
      filter.Q.value=.85;
      filter.frequency.setValueAtTime(from,time);
      filter.frequency.exponentialRampToValueAtTime(to,time+length);
      source.connect(filter);
      voice(source,filter,target,time,length,volume,attack);
    }
    function glass(target:StereoPannerNode,time:number,pitch:number,volume:number) {
      note(target,time,.175,hz(pitch),volume,'sine',1,.007);
      note(target,time,.082,hz(pitch)*2.01,volume*.23);
    }
    function cue(kind:Cue,x:number,value=0) {
      if (closed||context.state!=='running') return false;
      const time=context.currentTime+.008;
      const key=kind==='key'||kind==='space';
      const click=kind==='down'||kind==='up';
      const grid=Math.ceil((time-origin)/beat);
      // Keep simultaneous workers intelligible at the low master volume.
      if ((key&&time-lastKey<.033)||(click&&time-lastClick<.052)||(kind==='glass'&&grid-lastGlass<=1)) return false;
      const pan=output(x);
      if (key) {
        lastKey=time;
        hiss(pan,time,.028,kind==='space'?1800:3850,1250,.21);
        note(pan,time,.05,kind==='space'?89:152,.25,'triangle',.48);
      } else if (click) {
        lastClick=time;
        hiss(pan,time,.034,kind==='down'?1850:2950,kind==='down'?1080:1740,.22);
        note(pan,time,.037,kind==='down'?200:290,.15,'triangle',.56);
      } else if (kind==='snap') {
        hiss(pan,time,.044,4500,2400,.26);
        note(pan,time,.09,hz(80),.15,'sine',.82);
      } else if (kind==='grow') {
        note(pan,time,.085,hz(70+value*3),.21,'triangle',.92);
        hiss(pan,time,.023,3600,2250,.10);
      } else if (kind==='glass') {
        lastGlass=grid;
        const index=Math.min(pentatonic.length-1,Math.max(0,Math.round(x/width*6+(1-value)*6)));
        glass(pan,origin+grid*beat,pentatonic[index],.15);
      } else if (kind==='air') {
        hiss(pan,time,.40,430,2950,.24,.18);
      } else if (kind==='scatter') {
        [64,68,71,76].forEach((pitch,i)=>glass(pan,time+i*.062,pitch,.17-i*.025));
      } else {
        [52,59,64,68,71].forEach((pitch,i)=>note(pan,time+i*.011,.34,hz(pitch),i<2?.15:.10,'sine',1,.022));
      }
      const timer=window.setTimeout(()=>{pan.disconnect();cleanup.delete(timer);},580);
      cleanup.set(timer,pan);
      return true;
    }
    return {cue,close(){
      if (closed) return;
      closed=true;
      cleanup.forEach((pan,timer)=>{clearTimeout(timer);pan.disconnect();});
      cleanup.clear();
      master.disconnect();
      void context.close().catch(()=>{});
    }};
  } catch (error) {
    void context.close().catch(()=>{});
    throw error;
  }
}

export function IntroTalentAvatar({name,url}:{name:string;url?:string|null}){
  return <span className="intro-talent-avatar" aria-hidden="true">{url?<img src={url} alt=""/>:name.slice(-1)}</span>;
}

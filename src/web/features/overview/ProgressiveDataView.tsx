import {DataView} from '../../generated/DataView';
import {useProgressiveRows} from '../../utils/progressive-rows';

// Keep the generated view unchanged: this patch does not need action-row classes.
// Finish the small, visible board's layout before mounting the remaining films.
export function ProgressiveDataView({v}:{v:Record<string,any>}){
  const films=useProgressiveRows(v.films,true,24,v.pmRowsCanComplete!==false);
  return <DataView v={{...v,films,pmProgressivePending:films.length<(v.films?.length||0)}}/>;
}

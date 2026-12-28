import {CompanyPageHead} from '../../components/CompanyPageHead';
import {TalentStylePage} from '../talent/TalentStyle';
import '../../styles/company/company-library.css';

export function CompanyStylesPage({theme}:{theme:string}){
  return <div className="company-ui g4-styles" data-theme={theme}><main className="lib style-lib">
    <CompanyPageHead title="成片风格" section="资产与系统" description="各组默认的成片风格，也能按达人改"/>
    <TalentStylePage theme={theme} company/>
  </main></div>;
}

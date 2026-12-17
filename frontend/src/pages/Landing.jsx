import { ArrowDown, ArrowRight, ChartNoAxesCombined, CircleCheck, FileCode2, ListPlus, UserRoundCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Brand } from '../components/Brand.jsx';
import { useSession } from '../context/Session.jsx';
import './landing.css';

const workflow = [
  { stage: 'Report', icon: ListPlus, description: 'Create an incident or receive one through a webhook. Add severity, priority, and error logs.' },
  { stage: 'Assign', icon: UserRoundCheck, description: 'Assign a responder and move the incident to Investigating. Follow updates in the discussion.' },
  { stage: 'Diagnose', icon: FileCode2, description: 'Use the stack trace to find the relevant file. Check its syntax and review a suggested fix.' },
  { stage: 'Resolve', icon: CircleCheck, description: 'Download the checked draft, test it in your application, and mark the incident resolved.' },
  { stage: 'Review', icon: ChartNoAxesCombined, description: 'Review the incident history and track acknowledgment and resolution times in Analytics.' },
];

export function Landing() {
  const { user } = useSession();
  const primary = user ? '/app' : '/register';
  const label = user ? 'Open workspace' : 'Create an account';
  return <div className="public-home">
    <header className="public-nav"><div className="public-width">
      <Brand />
      <nav aria-label="Public navigation">
        <a href="#workflow" className="public-nav-workflow">Workflow</a>
        {!user && <Link to="/login">Sign in</Link>}
        <Link to={primary} className="public-button">{user ? label : 'Sign up'}</Link>
      </nav>
    </div></header>
    <main>
      <section className="public-hero">
        <div className="public-width public-hero-layout">
          <div className="public-hero-copy">
          <h1>Resolve production incidents with your team.</h1>
          <p>Assign a responder, trace the error to its source file, and keep the investigation and fix in one place.</p>
          <div className="public-actions">
            <Link className="public-button" to={primary}>{label}<ArrowRight size={17} aria-hidden="true" /></Link>
            <a href="#workflow">See the workflow <ArrowDown size={16} aria-hidden="true" /></a>
          </div>
          </div>
          <section className="public-example" aria-labelledby="example-title">
            <div className="public-example-bar"><FileCode2 size={16} aria-hidden="true" /> Example incident</div>
            <div className="public-example-body">
              <div className="public-example-title">
                <h2 id="example-title">Checkout returns HTTP 500</h2>
                <span>Investigating</span>
              </div>
              <dl>
                <div><dt>Priority</dt><dd>P2 · High</dd></div>
                <div><dt>Assigned to</dt><dd>API team</dd></div>
              </dl>
              <div className="public-example-source">
                <span>Source location from stack trace</span>
                <code>src/routes/checkout.js:42:18</code>
              </div>
              <p><CircleCheck size={16} aria-hidden="true" /> Next step: review and test the proposed fix</p>
            </div>
          </section>
        </div>
      </section>
      <section className="public-workflow public-width" id="workflow" aria-labelledby="workflow-title">
        <h2 id="workflow-title">How PulseOps works</h2>
        <ol>{workflow.map(({ stage, icon: Icon, description }) => <li key={stage}>
          <Icon size={21} aria-hidden="true" />
          <h3>{stage}</h3><p>{description}</p>
        </li>)}</ol>
      </section>
    </main>
  </div>;
}

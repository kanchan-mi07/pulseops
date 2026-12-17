import { Activity } from 'lucide-react';
import { Link } from 'react-router-dom';

export function Brand({ to = '/' }) {
  return <Link to={to} className="brand"><span className="brand-icon"><Activity size={20} aria-hidden="true" /></span>PulseOps</Link>;
}

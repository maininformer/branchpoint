import { useState } from 'react';
import { api } from '../api';
import type { Project } from '../types';

/**
 * Pinning the working directory is the one piece of configuration Branchpoint
 * genuinely needs, so it gets its own first-run screen rather than hiding in a
 * settings menu: Claude Code stores sessions per directory, and a wrong value
 * here means every resume quietly opens the wrong history.
 */
export function ProjectSetup(props: {
  dismissable: boolean;
  onClose: () => void;
  onCreated: (project: Project) => void | Promise<void>;
}) {
  const [name, setName] = useState('');
  const [cwd, setCwd] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim() || !cwd.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { project } = await api.createProject(name.trim(), cwd.trim());
      await props.onCreated(project);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setup-backdrop" onClick={() => props.dismissable && props.onClose()}>
      <div className="setup" onClick={(e) => e.stopPropagation()}>
        <h2>New project</h2>
        <p className="setup-lede">
          A project is a working directory. Claude Code stores its sessions per directory, so this
          path is pinned and used for every message and every fork.
        </p>

        <label>
          Name
          <input
            autoFocus
            value={name}
            placeholder="My repo"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
          />
        </label>

        <label>
          Working directory
          <input
            value={cwd}
            placeholder="~/code/my-repo"
            spellCheck={false}
            onChange={(e) => setCwd(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
          />
        </label>

        {error && <div className="banner banner-error">{error}</div>}

        <div className="setup-actions">
          {props.dismissable && (
            <button className="ghost" onClick={props.onClose}>
              Cancel
            </button>
          )}
          <button className="primary" onClick={submit} disabled={busy || !name.trim() || !cwd.trim()}>
            {busy ? 'Creating…' : 'Create project'}
          </button>
        </div>
      </div>
    </div>
  );
}

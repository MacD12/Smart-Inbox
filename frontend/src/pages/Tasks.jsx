import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { contactLabel } from '../format.js';
import { useI18n } from '../i18n/context.js';

const NEXT = { todo: 'in_progress', in_progress: 'done', done: 'todo' };

export default function Tasks({ tick, onOpen }) {
  const { t, timeAgo } = useI18n();
  const [tasks, setTasks] = useState([]);
  const load = () => api('/tasks').then(setTasks).catch(() => {});
  useEffect(() => { load(); }, [tick]);

  async function advance(task) { await api(`/tasks/${task._id}`, { method: 'PATCH', body: { status: NEXT[task.status] } }); load(); }

  return (
    <div>
      <h2>{t('tasks.title')}</h2>
      <p className="muted">{t('tasks.intro')}</p>
      <div className="kanban">
        {['todo', 'in_progress', 'done'].map((col) => (
          <div key={col} className="column">
            <h3>{t(`taskStatus.${col}`)} <span className="muted">{tasks.filter((x) => x.status === col).length}</span></h3>
            {tasks.filter((x) => x.status === col).map((task) => (
              <div key={task._id} className={`card task prio-${task.priority}`}>
                <b>{task.title}</b>
                <div className="muted">{contactLabel(task.contact, t('contact.unknown'))} · {timeAgo(task.createdAt)}{task.priority === 'high' && ` · ${t('tasks.urgent')}`}</div>
                <div className="actions">
                  <button onClick={() => advance(task)}>{t('tasks.moveTo', { status: t(`taskStatus.${NEXT[task.status]}`) })}</button>
                  {task.conversation && <button className="link" onClick={() => onOpen(task.conversation)}>{t('tasks.openChat')}</button>}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

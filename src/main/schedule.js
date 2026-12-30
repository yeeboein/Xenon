'use strict';
/** Whether a task is due. Tasks only run while Xenon is open. */
function isDue(task, now = new Date()) {
  if (!task.enabled) return false;
  const last = task.lastRun || 0;
  if (task.every === 'hourly') return now.getTime() - last >= 3600e3;
  const [h, m] = String(task.time || '09:00').split(':').map(Number);
  const slot = new Date(now);
  slot.setHours(h, m, 0, 0);
  if (task.every === 'weekly' && now.getDay() !== Number(task.day)) return false;
  return now >= slot && last < slot.getTime() && (task.created || 0) <= slot.getTime();
}

module.exports = { isDue };

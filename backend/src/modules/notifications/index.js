import { seedNotifications } from './seed.js';

/**
 * Bell notifications. The API lives in the core (GET /notifications, POST /notifications/:id/read,
 * services/notification.service.js) and web push in modules/push; this module only adds the demo
 * organization's notification history (see seed.js). Its folder name sorts after chat, holidays
 * and hr, so their demo records exist when it runs.
 */
export default {
  key: 'notifications',
  seed: seedNotifications,
};

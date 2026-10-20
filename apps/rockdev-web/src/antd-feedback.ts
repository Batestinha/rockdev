import {App,Modal,message} from 'antd';

// antd's static Modal.confirm and message render outside the themed tree, so in dark mode they
// appeared as white dialogs with antd-blue buttons. Calls go through the App context instead;
// the static API remains only as a fallback before the bridge mounts (for example in unit tests).
type Feedback=ReturnType<typeof App.useApp>;
let feedback:Feedback|undefined;

export function ThemedFeedbackBridge(){feedback=App.useApp();return null;}

export const themedConfirm=(config:Parameters<typeof Modal.confirm>[0])=>feedback?feedback.modal.confirm(config):Modal.confirm(config);
export const themedMessage={info:(...args:Parameters<Feedback['message']['info']>)=>(feedback?.message??message).info(...args)};

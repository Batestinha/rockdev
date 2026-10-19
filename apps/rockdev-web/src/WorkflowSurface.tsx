import type {ReactNode} from 'react';
import {Typography} from 'antd';

/** A consistent task heading without another nested card or scrolling region. */
/** Omit the title when the surrounding panel already shows it. */
export function WorkflowHeading({title,description,actions}:{title?:ReactNode;description?:ReactNode;actions?:ReactNode}){
  return <header className="workflow-heading"><div>{title?<Typography.Title level={3}>{title}</Typography.Title>:null}
    {description?<Typography.Paragraph type="secondary">{description}</Typography.Paragraph>:null}</div>
    {actions?<div className="workflow-heading-actions">{actions}</div>:null}</header>;
}

export function WorkflowSection({title,description,children}:{title:ReactNode;description?:ReactNode;children:ReactNode}){
  return <section className="workflow-section"><div className="workflow-section-heading"><Typography.Title level={4}>{title}</Typography.Title>
    {description?<Typography.Paragraph type="secondary">{description}</Typography.Paragraph>:null}</div>{children}</section>;
}

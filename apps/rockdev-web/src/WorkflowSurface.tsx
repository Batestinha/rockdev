import { BodyParagraph, Heading } from "@topomare/ui";
import type {ReactNode} from 'react';

/** A consistent task heading without another nested card or scrolling region. */
/** Omit the title when the surrounding panel already shows it. */
export function WorkflowHeading({title,description,actions}:{title?:ReactNode;description?:ReactNode;actions?:ReactNode}){
  return <header className="workflow-heading"><div>{title?<Heading level={3}>{title}</Heading>:null}
    {description?<BodyParagraph type="secondary">{description}</BodyParagraph>:null}</div>
    {actions?<div className="workflow-heading-actions">{actions}</div>:null}</header>;
}

export function WorkflowSection({title,description,children}:{title:ReactNode;description?:ReactNode;children:ReactNode}){
  return <section className="workflow-section"><div className="workflow-section-heading"><Heading level={4}>{title}</Heading>
    {description?<BodyParagraph type="secondary">{description}</BodyParagraph>:null}</div>{children}</section>;
}

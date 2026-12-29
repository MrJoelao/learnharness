"use client";

import { useLayoutEffect, useRef } from "react";
import { HostMarkdown } from "@/components/host-markdown";
import { mountCopyAction } from "./controls";
import { createUserMessage, type UserMessage } from "./user-message";

interface PlanChatTurnProps {
  instruction: string;
  reply?: string;
  locked: boolean;
  hasFollowing: boolean;
  edit: (text: string) => Promise<string | null>;
  remove: () => Promise<string | null>;
}

export function PlanChatTurnView(props: PlanChatTurnProps) {
  const userHost = useRef<HTMLDivElement>(null);
  const userMessage = useRef<UserMessage>(null);
  const replyHost = useRef<HTMLElement>(null);
  const latest = useRef(props);

  useLayoutEffect(() => {
    latest.current = props;
    userMessage.current?.update(props.instruction);
    userMessage.current?.setLocked(props.locked);
  }, [props]);

  useLayoutEffect(() => {
    const scope = new AbortController();
    const message = createUserMessage(latest.current.instruction, {
      signal: scope.signal,
      hasFollowing: () => latest.current.hasFollowing,
      edit: (text) => latest.current.edit(text),
      remove: () => latest.current.remove(),
    });
    message.setLocked(latest.current.locked);
    userMessage.current = message;
    userHost.current?.append(message.element);
    return () => {
      scope.abort();
      message.dispose();
      userMessage.current = null;
    };
  }, []);

  const { reply } = props;
  useLayoutEffect(() => {
    if (reply === undefined) return;
    const scope = new AbortController();
    const button = mountCopyAction(() => reply, "reply", scope.signal);
    replyHost.current?.append(button);
    return () => {
      scope.abort();
      button.remove();
    };
  }, [reply]);

  return (
    <div className="flex flex-col gap-4">
      <div ref={userHost} className="flex flex-col" />
      {reply !== undefined && (
        <article ref={replyHost} className="slp-assistant-message slp-assistant-message--assistant">
          <div className="slp-assistant-markdown"><HostMarkdown text={reply} /></div>
        </article>
      )}
    </div>
  );
}

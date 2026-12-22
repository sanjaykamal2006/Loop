"use client";

import React from "react";
import { Send } from "lucide-react";

interface ChatComposerProps {
  /** When set, the ride is cancelled/ended: composer is disabled with this reason. */
  readOnlyReason?: string | null;
  newMessage: string;
  onInputChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSendMessage: () => void;
  cardBg: string;
  border: string;
  isDark: boolean;
}

export function ChatComposer({
  readOnlyReason,
  newMessage,
  onInputChange,
  onSendMessage,
  cardBg,
  border,
  isDark,
}: ChatComposerProps) {
  const canSend = Boolean(newMessage.trim()) && !readOnlyReason;
  return (
    <div className="shrink-0 px-4 pb-5 pt-2 z-20">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSendMessage();
        }}
        autoComplete="off"
        className={`${cardBg} border ${border} rounded-[24px] p-1.5 flex gap-2 shadow-xl items-center`}
      >
        {/* A message box, not a search box: type="text" so screen readers and
            keyboards treat it as composing. The data-* hints only stop
            password managers from offering to fill it. */}
        <input
          type="text"
          name="message"
          autoComplete="off"
          autoCorrect="on"
          autoCapitalize="sentences"
          spellCheck="true"
          enterKeyHint="send"
          data-lpignore="true"
          data-1p-ignore="true"
          data-form-type="other"
          value={newMessage}
          onChange={onInputChange}
          disabled={Boolean(readOnlyReason)}
          aria-label={readOnlyReason ? "Message input disabled: chat is read-only" : "Message"}
          placeholder={readOnlyReason ? "Chat is read-only" : "Message..."}
          className="flex-1 min-w-0 min-h-11 bg-transparent px-4 text-base font-medium outline-none border-none ring-0 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0 disabled:cursor-not-allowed"
        />
        <button
          type="submit"
          aria-label="Send message"
          disabled={!canSend}
          className={`w-11 h-11 rounded-[16px] flex items-center justify-center shrink-0 transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current ${
            canSend
              ? `${isDark ? "bg-[#FFC554] text-black" : "bg-[#FFC554] text-black"} active:scale-90 cursor-pointer shadow-sm`
              : `${
                  isDark ? "bg-white/10 text-zinc-500" : "bg-black/5 text-zinc-400"
                } cursor-not-allowed`
          }`}
        >
          <Send size={16} strokeWidth={2.5} aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}

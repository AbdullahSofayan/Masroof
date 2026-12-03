import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

const markdownComponents = {
  p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-1.5 list-disc space-y-1 ps-5 first:mt-0 last:mb-0">{children}</ul>,
  ol: ({ children }) => <ol className="my-1.5 list-decimal space-y-1 ps-5 first:mt-0 last:mb-0">{children}</ol>,
  li: ({ children }) => <li className="leading-6">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-slate-900">{children}</strong>,
  h1: ({ children }) => <h1 className="mt-2 mb-1 text-base font-bold text-slate-900 first:mt-0">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-2 mb-1 text-sm font-bold text-slate-900 first:mt-0">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-2 mb-1 text-sm font-semibold text-slate-900 first:mt-0">{children}</h3>,
  code: ({ inline, className, children, ...props }) => {
    const isInline = inline ?? !className;
    if (isInline) {
      return (
        <code
          className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[12px] text-slate-900"
          {...props}
        >
          {children}
        </code>
      );
    }
    return (
      <pre className="my-2 overflow-x-auto rounded-lg bg-slate-900 p-2.5 text-xs text-slate-100">
        <code className={className} {...props}>
          {children}
        </code>
      </pre>
    );
  },
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-emerald-700 underline underline-offset-2 hover:text-emerald-800"
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="w-full border-collapse text-left text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-slate-50 text-slate-700">{children}</thead>,
  th: ({ children }) => <th className="border-b border-slate-200 px-2.5 py-1.5 font-semibold">{children}</th>,
  td: ({ children }) => <td className="border-b border-slate-100 px-2.5 py-1.5 text-slate-700">{children}</td>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-s-2 border-emerald-500 ps-3 text-slate-600">
      {children}
    </blockquote>
  ),
};

export default function ChatMessage({ message }) {
  const isUser = message.role === "user";

  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        dir="auto"
        className={`max-w-[88%] break-words rounded-2xl px-3.5 py-2.5 text-sm leading-6 ${
          isUser
            ? "whitespace-pre-wrap rounded-br-md bg-emerald-600 text-white"
            : "rounded-bl-md bg-slate-100 text-slate-800"
        }`}
      >
        {isUser ? (
          message.content
        ) : (
          <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {message.content}
          </Markdown>
        )}
      </div>
    </div>
  );
}

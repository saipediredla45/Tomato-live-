import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bot, Loader2, RotateCcw, Send, User } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';

interface OrderTrackingChatProps {
  orderId: string;
  orderNumber?: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  source?: 'ai' | 'fallback';
  createdAt: string;
}

const SUGGESTED_QUESTIONS = [
  'Where is my order?',
  'Why is my order late?',
  'Has my rider picked up my food?',
  'What is my estimated delivery time?',
] as const;

function buildWelcomeMessage(orderNumber?: string): ChatMessage {
  return {
    id: `welcome-${Date.now()}`,
    role: 'assistant',
    text: `Ask about ${orderNumber ? `order ${orderNumber}` : 'this order'} for live status, courier updates, or arrival times in IST.`,
    source: 'fallback',
    createdAt: new Date().toISOString(),
  };
}

export function OrderTrackingChat({ orderId, orderNumber }: OrderTrackingChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    buildWelcomeMessage(orderNumber),
  ]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedQuestion, setFailedQuestion] = useState<string | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const prevOrderIdRef = useRef(orderId);

  useEffect(() => {
    if (prevOrderIdRef.current !== orderId) {
      prevOrderIdRef.current = orderId;
      setMessages([buildWelcomeMessage(orderNumber)]);
      setInput('');
      setError(null);
      setFailedQuestion(null);
    }
  }, [orderId, orderNumber]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, isLoading]);

  async function submitQuestion(rawQuestion: string, options?: { isRetry?: boolean }) {
    const question = rawQuestion.trim();
    if (!question || isLoading) return;

    setError(null);
    setFailedQuestion(null);
    if (!options?.isRetry) {
      setInput('');
      const userMessage: ChatMessage = {
        id: `user-${Date.now()}`,
        role: 'user',
        text: question,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMessage]);
    }
    setIsLoading(true);

    try {
      const response = await apiClient.post<{
        answer?: string;
        source?: 'ai' | 'fallback';
        generatedAt?: string;
      }>(
        '/api/ai/track/ask',
        { orderId, question },
        { timeout: 10_000 },
      );

      const body = response.data;
      if (!body?.answer) {
        throw new Error('Unable to answer right now. Please try again.');
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-${Date.now()}`,
          role: 'assistant',
          text: body.answer!,
          source: body.source === 'ai' ? 'ai' : 'fallback',
          createdAt: body.generatedAt || new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setFailedQuestion(question);
      setError(getApiErrorMessage(err, 'Unable to answer right now. Please try again.'));
    } finally {
      setIsLoading(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitQuestion(input);
  }

  return (
    <section
      aria-label="Order tracking assistant"
      className="flex flex-col rounded-xl border border-zinc-200 bg-white"
    >
      <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-50 text-red-600">
            <Bot className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">Order Tracking Assistant</h2>
            <p className="text-xs text-zinc-500">Answers strictly from your live order record</p>
          </div>
        </div>
      </div>

      <div
        role="log"
        aria-live="polite"
        aria-busy={isLoading}
        className="max-h-[300px] space-y-3 overflow-y-auto px-5 py-4"
      >
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex items-start gap-2.5 ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}
          >
            <div
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                msg.role === 'user'
                  ? 'bg-zinc-900 text-white'
                  : 'border border-zinc-200 bg-zinc-50 text-zinc-700'
              }`}
            >
              {msg.role === 'user' ? (
                <User className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Bot className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </div>

            <div
              className={`max-w-[82%] rounded-lg px-3.5 py-2.5 text-sm leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-zinc-900 text-white'
                  : 'border border-zinc-200 bg-zinc-50 text-zinc-800'
              }`}
            >
              <p className="whitespace-pre-wrap">{msg.text}</p>
              {msg.role === 'assistant' && !msg.id.startsWith('welcome') && (
                <p className="mt-1.5 text-[11px] text-zinc-500">
                  {msg.source === 'ai' ? 'Assistant · live update' : 'Instant live update'}
                </p>
              )}
            </div>
          </div>
        ))}

        {isLoading && (
          <div className="flex items-start gap-2.5">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-zinc-50 text-zinc-700">
              <Bot className="h-3.5 w-3.5" aria-hidden="true" />
            </div>
            <div className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-600">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-red-600" aria-hidden="true" />
              Checking live order status...
            </div>
          </div>
        )}

        <div ref={listEndRef} />
      </div>

      <div className="border-t border-zinc-200 px-5 py-3">
        <div className="mb-3 flex flex-wrap gap-1.5">
          {SUGGESTED_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={isLoading}
              onClick={() => void submitQuestion(q)}
              className="rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {q}
            </button>
          ))}
        </div>

        {error && (
          <div
            role="alert"
            className="mb-3 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
          >
            <span>{error}</span>
            {failedQuestion && (
              <button
                type="button"
                disabled={isLoading}
                onClick={() => void submitQuestion(failedQuestion, { isRetry: true })}
                className="inline-flex shrink-0 items-center gap-1 font-semibold text-red-800 hover:underline disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Retry
              </button>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <label htmlFor="tracking-ai-question" className="sr-only">
            Ask a question about your order
          </label>
          <input
            id="tracking-ai-question"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            maxLength={500}
            disabled={isLoading}
            placeholder="Ask where your order is, pickup status, or ETA..."
            className="flex-1 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-red-500 focus:outline-none focus:ring-2 focus:ring-red-100 disabled:bg-zinc-50"
          />
          <button
            type="submit"
            disabled={isLoading || input.trim().length < 2}
            className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="h-4 w-4" aria-hidden="true" />
            )}
            Send
          </button>
        </form>
      </div>
    </section>
  );
}

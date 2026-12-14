import { useEffect, useState, type MouseEvent } from 'react';
import Layout from '../components/Layout';
import ContextMenu from '../components/ContextMenu';
import { useToast } from '../components/Toast';
import { useContextMenu, type ContextMenuItem, type ContextMenuState, type OpenMenu } from '../lib/useContextMenu';
import { useLongPress } from '../lib/useLongPress';
import { useAuth } from '../lib/auth';
import {
  listConversations,
  createConversation,
  getConversationMessages,
  appendConversationMessage,
  renameConversation,
  deleteConversation,
} from '../lib/conversations';
import { chatWithCopilot } from '../lib/aiService';
import {
  listDoctorDirectory,
  listDmThreads,
  getDmMessages,
  sendDm,
  editDm,
  deleteDm,
  listChannels,
  getChannelMessages,
  sendChannelMessage,
  editChannelMessage,
  deleteChannelMessage,
} from '../lib/messages';
import { errorMessage } from '../lib/api';
import type {
  Channel,
  ChannelMessage,
  ChatRole,
  Conversation,
  ConversationMessage,
  DirectMessage,
  DirectoryDoctor,
  DmThread,
} from '../types';

/** One rendered chat bubble — AI copilot turn, DM, or channel message. */
interface Bubble {
  id?: string;
  from: 'me' | 'them';
  time: string;
  text: string;
  degraded?: boolean;
  authorName?: string | null;
  authorAvatar?: string | null;
}

/** What <Avatar> needs: an icon, or an image URL (falls back to a placeholder). */
interface AvatarConv {
  icon?: string;
  avatar?: string | null;
  name?: string;
}

/** The open thread's header: name plus avatar/icon and a subtitle. */
interface ActiveConv extends AvatarConv {
  name: string;
  role?: string | null;
  tag?: string;
  status?: string;
}

interface ListItemBase extends ActiveConv {
  time: string;
  preview: string;
  unread?: number;
}
type ListItem =
  | (ListItemBase & { kind: 'ai'; id: 'ai' })
  | (ListItemBase & { kind: 'dm'; id: number })
  | (ListItemBase & { kind: 'channel'; id: number });

/** Which thread is open: the AI copilot, a DM (doctor id), or a channel (department id). */
type Selection = { kind: 'ai'; id: null } | { kind: 'dm'; id: number } | { kind: 'channel'; id: number };

type Tab = 'chats' | 'channels';

const PLACEHOLDER = 'https://www.gstatic.com/labs-code/stitch/stitch-placeholder-300x300.svg';

const AI_SUGGESTIONS = [
  'What are the current risks across my active cases?',
  'Summarize every case I am working on right now.',
  'Which patients have unresolved emergency alerts?',
  'Any cross-department treatment conflicts I should know about?',
];

const AI_ITEM: ListItem = {
  id: 'ai',
  kind: 'ai',
  name: 'AI Copilot',
  tag: '(All active cases)',
  icon: 'smart_toy',
  status: 'online',
  time: '',
  preview: 'Ask about any active case you’re working on.',
};

function nowTime() {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function fmtUpdated(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function dbMessageToBubble(m: ConversationMessage): Bubble {
  return { from: m.role === 'user' ? 'me' : 'them', time: nowTime(), text: m.content, degraded: false };
}

function dmRowToBubble(m: DirectMessage, myId: number | undefined): Bubble {
  return { id: m.id, from: m.sender_id === myId ? 'me' : 'them', time: fmtTime(m.created_at), text: m.content };
}

function channelRowToBubble(m: ChannelMessage, myId: number | undefined): Bubble {
  return {
    id: m.id,
    from: m.author_id === myId ? 'me' : 'them',
    time: fmtTime(m.created_at),
    text: m.content,
    authorName: m.author_name,
    authorAvatar: m.author_avatar_url,
  };
}

function dmThreadToListItem(t: DmThread): ListItem {
  return {
    id: t.id,
    kind: 'dm',
    name: t.full_name,
    role: t.department_name,
    avatar: t.avatar_url || PLACEHOLDER,
    status: 'online',
    time: t.last_created_at ? fmtUpdated(t.last_created_at) : '',
    preview: t.last_content || 'No messages yet',
    unread: t.unread_count > 0 ? t.unread_count : undefined,
  };
}

function channelToListItem(c: Channel): ListItem {
  return {
    id: c.id,
    kind: 'channel',
    name: c.name,
    role: 'Department Channel',
    icon: c.icon_key || 'group',
    time: c.last_created_at ? fmtUpdated(c.last_created_at) : '',
    preview: c.last_content ? `${c.last_author_name}: ${c.last_content}` : 'No messages yet',
  };
}

function Avatar({ conv, size = 10 }: { conv: AvatarConv; size?: number }) {
  const dim = size === 8 ? 'w-8 h-8' : 'w-10 h-10';
  if (conv.icon) {
    return (
      <div className={`${dim} rounded-full bg-[#E0E0FF] flex items-center justify-center text-[#2304CF] font-bold shrink-0`}>
        <span className="material-symbols-outlined text-[20px]">{conv.icon}</span>
      </div>
    );
  }
  return (
    <img
      className={`${dim} rounded-full object-cover border border-slate-200 shrink-0`}
      src={conv.avatar || PLACEHOLDER}
      alt={conv.name}
    />
  );
}

export default function Messages() {
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>('chats');
  const [draft, setDraft] = useState('');

  // selection.kind: 'ai' | 'dm' | 'channel'; selection.id: doctorId | departmentId | null
  const [selection, setSelection] = useState<Selection>({ kind: 'ai', id: null });

  const { showToast } = useToast();
  const { menu, openMenu, closeMenu } = useContextMenu();
  const [aiBusy, setAiBusy] = useState(false);

  // AI copilot history — persisted in the backend, separate from real DMs/channels.
  const [aiSidebarOpen, setAiSidebarOpen] = useState(true);
  const [aiConversations, setAiConversations] = useState<Conversation[]>([]);
  const [aiConvLoading, setAiConvLoading] = useState(false);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [aiMessages, setAiMessages] = useState<Bubble[]>([]);

  // Real doctor-to-doctor messaging.
  const [dmThreads, setDmThreads] = useState<DmThread[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [directory, setDirectory] = useState<DirectoryDoctor[]>([]);
  const [showNewMessage, setShowNewMessage] = useState(false);
  const [threadMessages, setThreadMessages] = useState<Bubble[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);

  const isAiThread = selection.kind === 'ai';
  const activeMessages = isAiThread ? aiMessages : threadMessages;

  const active: ActiveConv = (() => {
    if (isAiThread) return AI_ITEM;
    if (selection.kind === 'dm') {
      const src =
        dmThreads.find((t) => t.id === selection.id) || directory.find((d) => d.id === selection.id);
      return {
        name: src?.full_name || 'Doctor',
        role: src?.department_name,
        avatar: src?.avatar_url || PLACEHOLDER,
        status: 'online',
      };
    }
    const c = channels.find((c) => c.id === selection.id);
    return { name: c ? `${c.name} Channel` : 'Channel', role: 'Department Channel', icon: c?.icon_key || 'group' };
  })();

  useEffect(() => {
    if (isAiThread) refreshConversations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAiThread]);

  useEffect(() => {
    if (!user) return;
    refreshDirectory();
    refreshDmThreads();
    refreshChannels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // Poll the open DM/channel thread so replies show up without a manual refresh.
  useEffect(() => {
    if (selection.kind !== 'dm' && selection.kind !== 'channel') return;
    const id = setInterval(() => {
      if (selection.kind === 'dm') silentlyRefreshDm(selection.id);
      else silentlyRefreshChannel(selection.id);
    }, 4000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  async function refreshConversations() {
    setAiConvLoading(true);
    try {
      const r = await listConversations();
      setAiConversations(r.conversations);
    } catch (e) {
      showToast(`Couldn't load chat history: ${errorMessage(e)}`, 'error');
    } finally {
      setAiConvLoading(false);
    }
  }

  async function refreshDirectory() {
    try {
      const r = await listDoctorDirectory();
      setDirectory(r.doctors);
    } catch (e) {
      showToast(`Couldn't load doctor directory: ${errorMessage(e)}`, 'error');
    }
  }

  async function refreshDmThreads() {
    try {
      const r = await listDmThreads();
      setDmThreads(r.threads);
    } catch {
      // background refresh — ignore transient failures
    }
  }

  async function refreshChannels() {
    try {
      const r = await listChannels();
      setChannels(r.channels);
    } catch {
      // background refresh — ignore transient failures
    }
  }

  async function silentlyRefreshDm(doctorId: number) {
    try {
      const r = await getDmMessages(doctorId);
      setThreadMessages(r.messages.map((m) => dmRowToBubble(m, user?.id)));
    } catch {
      // ignore transient poll failures
    }
  }

  async function silentlyRefreshChannel(departmentId: number) {
    try {
      const r = await getChannelMessages(departmentId);
      setThreadMessages(r.messages.map((m) => channelRowToBubble(m, user?.id)));
    } catch {
      // ignore transient poll failures
    }
  }

  async function selectDm(doctorId: number) {
    setSelection({ kind: 'dm', id: doctorId });
    setShowNewMessage(false);
    setThreadLoading(true);
    try {
      const r = await getDmMessages(doctorId);
      setThreadMessages(r.messages.map((m) => dmRowToBubble(m, user?.id)));
      refreshDmThreads();
    } catch (e) {
      showToast(`Couldn't load conversation: ${errorMessage(e)}`, 'error');
    } finally {
      setThreadLoading(false);
    }
  }

  async function selectChannel(departmentId: number) {
    setSelection({ kind: 'channel', id: departmentId });
    setThreadLoading(true);
    try {
      const r = await getChannelMessages(departmentId);
      setThreadMessages(r.messages.map((m) => channelRowToBubble(m, user?.id)));
    } catch (e) {
      showToast(`Couldn't load channel: ${errorMessage(e)}`, 'error');
    } finally {
      setThreadLoading(false);
    }
  }

  async function selectConversation(id: string) {
    setActiveConversationId(id);
    setAiMessages([]);
    try {
      const r = await getConversationMessages(id);
      setAiMessages(r.messages.map(dbMessageToBubble));
    } catch (e) {
      showToast(`Couldn't load conversation: ${errorMessage(e)}`, 'error');
    }
  }

  async function newAiChat() {
    try {
      const r = await createConversation();
      setAiConversations((cs) => [{ id: r.conversation.id, title: r.conversation.title, updated_at: r.conversation.updated_at }, ...cs]);
      setActiveConversationId(r.conversation.id);
      setAiMessages([]);
    } catch (e) {
      showToast(`Couldn't start a new chat: ${errorMessage(e)}`, 'error');
    }
  }

  async function renameAiChat(id: string, title: string) {
    try {
      await renameConversation(id, title);
      setAiConversations((cs) => cs.map((c) => (c.id === id ? { ...c, title } : c)));
    } catch (e) {
      showToast(`Couldn't rename conversation: ${errorMessage(e)}`, 'error');
    }
  }

  async function deleteAiChat(id: string) {
    if (!window.confirm('Delete this conversation? This cannot be undone.')) return;
    try {
      await deleteConversation(id);
      setAiConversations((cs) => cs.filter((c) => c.id !== id));
      if (activeConversationId === id) {
        setActiveConversationId(null);
        setAiMessages([]);
      }
      showToast('Conversation deleted.', 'success');
    } catch (e) {
      showToast(`Couldn't delete conversation: ${errorMessage(e)}`, 'error');
    }
  }

  async function sendMessage(text?: string) {
    const content = (text ?? draft).trim();
    if (!content) return;

    if (selection.kind === 'dm') {
      setDraft('');
      try {
        const r = await sendDm(selection.id, content);
        setThreadMessages((m) => [...m, dmRowToBubble(r.message, user?.id)]);
        refreshDmThreads();
      } catch (e) {
        showToast(`Couldn't send message: ${errorMessage(e)}`, 'error');
      }
      return;
    }

    if (selection.kind === 'channel') {
      setDraft('');
      try {
        const r = await sendChannelMessage(selection.id, content);
        setThreadMessages((m) => [...m, channelRowToBubble(r.message, user?.id)]);
        refreshChannels();
      } catch (e) {
        showToast(`Couldn't send message: ${errorMessage(e)}`, 'error');
      }
      return;
    }

    // AI copilot
    setDraft('');
    const priorHistory = aiMessages.map((m): { role: ChatRole; content: string } => ({
      role: m.from === 'me' ? 'user' : 'assistant',
      content: m.text,
    }));
    setAiMessages((m) => [...m, { from: 'me', time: nowTime(), text: content }]);
    setAiBusy(true);

    try {
      let conversationId = activeConversationId;
      if (!conversationId) {
        const r = await createConversation();
        const newId = r.conversation.id;
        conversationId = newId;
        setActiveConversationId(newId);
        setAiConversations((cs) => [{ id: newId, title: r.conversation.title, updated_at: r.conversation.updated_at }, ...cs]);
      }

      await appendConversationMessage(conversationId, { role: 'user', content });

      const reply = await chatWithCopilot({
        messages: [...priorHistory, { role: 'user', content }],
        conversationId,
        doctorId: user?.id,
      });

      setAiMessages((m) => [...m, { from: 'them', time: nowTime(), text: reply.content, degraded: reply.degraded }]);
      await appendConversationMessage(conversationId, { role: 'assistant', content: reply.content });
      await refreshConversations();
    } catch (e) {
      setAiMessages((m) => [...m, { from: 'them', time: nowTime(), text: `Error: ${errorMessage(e)}`, degraded: true }]);
    } finally {
      setAiBusy(false);
    }
  }

  async function saveMessageEdit(index: number, text: string) {
    const m = threadMessages[index];
    // Only DM/channel bubbles are editable, and those always carry a server id.
    const id = m?.id as string;
    try {
      if (selection.kind === 'dm') await editDm(id, text);
      else await editChannelMessage(id, text);
      setThreadMessages((t) => t.map((mm, i) => (i === index ? { ...mm, text } : mm)));
      showToast('Message updated.', 'success');
    } catch (e) {
      showToast(`Couldn't update message: ${errorMessage(e)}`, 'error');
    }
  }

  async function deleteMessage(index: number) {
    if (!window.confirm('Are you sure you want to delete this message?')) return;
    const m = threadMessages[index];
    const id = m?.id as string;
    try {
      if (selection.kind === 'dm') await deleteDm(id);
      else await deleteChannelMessage(id);
      setThreadMessages((t) => t.filter((_, i) => i !== index));
      showToast('Message deleted.', 'success');
    } catch (e) {
      showToast(`Couldn't delete message: ${errorMessage(e)}`, 'error');
    }
  }

  const sidebarItems: ListItem[] = tab === 'chats' ? [AI_ITEM, ...dmThreads.map(dmThreadToListItem)] : channels.map(channelToListItem);

  function isItemActive(item: ListItem): boolean {
    if (item.kind === 'ai') return isAiThread;
    return selection.kind === item.kind && selection.id === item.id;
  }

  function selectItem(item: ListItem) {
    if (item.kind === 'ai') setSelection({ kind: 'ai', id: null });
    else if (item.kind === 'dm') selectDm(item.id);
    else selectChannel(item.id);
  }

  return (
    <Layout>
      <div className="flex-1 overflow-hidden px-6 md:px-8 pb-8">
        <div className="h-full flex rounded-[24px] bg-white shadow-[0_4px_30px_rgba(0,0,0,0.05)] border border-slate-100 overflow-hidden">
          {/* Conversations list */}
          <div className="w-80 shrink-0 border-r border-slate-100 flex flex-col bg-slate-50/60 relative">
            <div className="p-4 flex justify-between items-center">
              <h2 className="text-lg font-bold text-[#0F172A]">Messages</h2>
              <button
                type="button"
                onClick={() => setShowNewMessage((s) => !s)}
                className="bg-[#2304CF] text-white p-1.5 rounded-lg hover:bg-[#1c00a6] transition-colors"
                title="New message"
              >
                <span className="material-symbols-outlined text-[18px]">edit_square</span>
              </button>
            </div>

            {showNewMessage && (
              <div className="absolute top-14 right-4 z-10 w-64 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
                <div className="px-3 py-2 border-b border-slate-100 text-xs font-bold text-slate-500 uppercase tracking-wide">
                  Start a conversation
                </div>
                <div className="max-h-72 overflow-y-auto custom-scrollbar">
                  {directory.length === 0 && <p className="text-xs text-slate-400 px-3 py-3">No other doctors found.</p>}
                  {directory.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => { setTab('chats'); selectDm(d.id); }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-slate-50 text-left"
                    >
                      <Avatar conv={{ avatar: d.avatar_url }} size={8} />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">{d.full_name}</p>
                        <p className="text-[11px] text-slate-500 truncate">{d.department_name || d.title}</p>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="px-4 mb-3">
              <div className="relative flex items-center bg-white rounded-lg border border-slate-200 focus-within:border-[#2304CF] transition-all">
                <span className="material-symbols-outlined text-slate-400 ml-3 mr-1.5 text-[18px]">search</span>
                <input
                  type="text"
                  placeholder="Search messages..."
                  className="w-full bg-transparent border-none text-sm text-slate-900 placeholder:text-slate-400 focus:ring-0 py-2 rounded-r-lg"
                />
              </div>
            </div>
            <div className="flex px-4 gap-4 mb-3 border-b border-slate-100">
              {(['chats', 'channels'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={
                    tab === t
                      ? 'text-[#2304CF] text-xs font-bold pb-2 border-b-2 border-[#2304CF] capitalize'
                      : 'text-slate-500 text-xs font-bold pb-2 border-b-2 border-transparent hover:text-slate-900 capitalize transition-colors'
                  }
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto custom-scrollbar px-2 pb-2">
              <div className="flex flex-col gap-1">
                {sidebarItems.map((c) => (
                  <button
                    key={`${c.kind}-${c.id}`}
                    type="button"
                    onClick={() => selectItem(c)}
                    className={`flex items-start gap-3 px-3 py-3 rounded-xl text-left relative transition-colors ${
                      isItemActive(c) ? 'bg-white border border-slate-200 shadow-sm' : 'hover:bg-white/70'
                    }`}
                  >
                    <div className="relative mt-0.5">
                      <Avatar conv={c} />
                      {c.status && (
                        <div
                          className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white ${
                            c.status === 'online' ? 'bg-emerald-500' : 'bg-amber-400'
                          }`}
                        ></div>
                      )}
                    </div>
                    <div className="flex-1 overflow-hidden">
                      <div className="flex justify-between items-baseline mb-0.5">
                        <span className="text-sm text-slate-900 truncate font-bold">
                          {c.name} {c.tag && <span className="text-slate-500 font-normal">{c.tag}</span>}
                        </span>
                        <span className="text-[10px] text-slate-400 shrink-0 ml-1">{c.time}</span>
                      </div>
                      {c.role && (
                        <span className="text-[#2304CF] text-[11px] font-medium block mb-0.5">{c.role}</span>
                      )}
                      <span className="text-slate-500 truncate block text-[13px]">{c.preview}</span>
                    </div>
                    {c.unread && (
                      <div className="absolute right-3 top-1/2 -translate-y-1/2 w-5 h-5 bg-[#2304CF] rounded-full text-white text-[10px] flex items-center justify-center font-bold">
                        {c.unread}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* AI copilot history sidebar — only shown for the AI Copilot thread */}
          {isAiThread && (
            <AiHistorySidebar
              open={aiSidebarOpen}
              onToggle={() => setAiSidebarOpen((o) => !o)}
              conversations={aiConversations}
              loading={aiConvLoading}
              activeId={activeConversationId}
              onSelect={selectConversation}
              onNew={newAiChat}
              onRename={renameAiChat}
              onDelete={deleteAiChat}
            />
          )}

          {/* Active thread */}
          <div className="flex-1 flex flex-col bg-white relative min-w-0">
            <div className="h-16 px-6 border-b border-slate-100 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <Avatar conv={active} />
                <div className="flex flex-col">
                  <span className="text-base font-semibold text-[#0F172A]">
                    {active.name} {active.tag && <span className="text-slate-500 font-normal text-sm">{active.tag}</span>}
                  </span>
                  {active.role && <span className="text-[#2304CF] text-xs font-medium">{active.role}</span>}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button type="button" className="text-slate-500 hover:text-[#2304CF] transition-colors p-2 rounded-full hover:bg-slate-100">
                  <span className="material-symbols-outlined">call</span>
                </button>
                <button type="button" className="text-slate-500 hover:text-[#2304CF] transition-colors p-2 rounded-full hover:bg-slate-100">
                  <span className="material-symbols-outlined">videocam</span>
                </button>
                <button type="button" className="text-slate-500 hover:text-[#2304CF] transition-colors p-2 rounded-full hover:bg-slate-100">
                  <span className="material-symbols-outlined">more_vert</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar p-6 flex flex-col gap-5">
              {isAiThread && activeMessages.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center gap-4">
                  <div className="w-14 h-14 rounded-full bg-[#E0E0FF] text-[#2304CF] flex items-center justify-center">
                    <span className="material-symbols-outlined text-[28px]">auto_awesome</span>
                  </div>
                  <div>
                    <p className="font-bold text-slate-900">Ask about any active case</p>
                    <p className="text-sm text-slate-500 mt-1 max-w-sm">
                      Grounded in every active case your department is currently working on — allergies, treatments, orders, and discussion notes.
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2 max-w-md">
                    {AI_SUGGESTIONS.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => sendMessage(s)}
                        className="text-xs font-medium text-[#2304CF] bg-[#E0E0FF]/60 hover:bg-[#E0E0FF] rounded-full px-3 py-1.5 transition-colors"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              ) : !isAiThread && !threadLoading && activeMessages.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 text-slate-400">
                  <span className="material-symbols-outlined text-[32px]">forum</span>
                  <p className="text-sm">No messages yet — say hello.</p>
                </div>
              ) : (
                <>
                  <div className="flex justify-center my-1">
                    <span className="bg-slate-100 text-slate-500 text-[10px] font-semibold px-3 py-1 rounded-full uppercase tracking-wider">
                      Today
                    </span>
                  </div>
                  {activeMessages.map((m, i) => (
                    <MessageBubble
                      key={m.id ?? i}
                      m={m}
                      index={i}
                      active={active}
                      menu={menu}
                      openMenu={openMenu}
                      onSave={saveMessageEdit}
                      onDelete={deleteMessage}
                      readOnly={isAiThread}
                    />
                  ))}
                  {isAiThread && aiBusy && (
                    <div className="flex gap-3 max-w-2xl">
                      <div className="mt-1 shrink-0">
                        <Avatar conv={active} size={8} />
                      </div>
                      <div className="bg-slate-50 border border-slate-100 rounded-2xl rounded-tl-sm p-3.5 text-sm text-slate-500 animate-pulse">
                        Thinking…
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="p-4 shrink-0">
              <div className="bg-white border border-slate-200 rounded-xl focus-within:border-[#2304CF] shadow-sm transition-all flex flex-col overflow-hidden">
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      sendMessage();
                    }
                  }}
                  disabled={isAiThread && aiBusy}
                  placeholder={isAiThread ? 'Ask anything about your active cases...' : 'Type a message...'}
                  spellCheck={false}
                  className="w-full bg-transparent border-none focus:ring-0 text-sm text-slate-900 p-4 resize-none h-14 placeholder:text-slate-400 disabled:opacity-60"
                />
                <div className="flex justify-between items-center px-2 pb-2">
                  <div className="flex gap-1 text-slate-500">
                    <button type="button" className="p-2 hover:bg-slate-100 rounded-lg transition-colors" title="Attach">
                      <span className="material-symbols-outlined text-[20px]">attach_file</span>
                    </button>
                    <button type="button" className="p-2 hover:bg-slate-100 rounded-lg transition-colors" title="Image">
                      <span className="material-symbols-outlined text-[20px]">image</span>
                    </button>
                    <button type="button" className="p-2 hover:bg-slate-100 rounded-lg transition-colors" title="Emoji">
                      <span className="material-symbols-outlined text-[20px]">sentiment_satisfied</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => sendMessage()}
                    disabled={isAiThread && (aiBusy || !draft.trim())}
                    className="bg-[#2304CF] hover:bg-[#1c00a6] text-white p-2 rounded-lg transition-colors flex items-center justify-center disabled:opacity-50"
                  >
                    <span className="material-symbols-outlined text-[20px]">send</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}
    </Layout>
  );
}

interface ConversationActions {
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

interface AiHistorySidebarProps extends ConversationActions {
  open: boolean;
  onToggle: () => void;
  conversations: Conversation[];
  loading: boolean;
  activeId: string | null;
  onNew: () => void;
}

function AiHistorySidebar({
  open,
  onToggle,
  conversations,
  loading,
  activeId,
  onSelect,
  onNew,
  onRename,
  onDelete,
}: AiHistorySidebarProps) {
  return (
    <div
      className={`shrink-0 border-r border-slate-100 bg-[#F8FAFC] flex flex-col transition-all duration-200 overflow-hidden ${
        open ? 'w-60' : 'w-14'
      }`}
    >
      <div className={`flex items-center p-3 ${open ? 'justify-between' : 'justify-center'}`}>
        {open && <span className="text-xs font-bold text-slate-500 uppercase tracking-wide">Chat history</span>}
        <button
          type="button"
          onClick={onToggle}
          title={open ? 'Collapse history' : 'Expand history'}
          className="p-1.5 rounded-lg hover:bg-[#E0E0FF] text-slate-500 hover:text-[#2304CF] transition-colors"
        >
          <span className="material-symbols-outlined text-[18px]">{open ? 'chevron_left' : 'chevron_right'}</span>
        </button>
      </div>

      <div className="px-2">
        <button
          type="button"
          onClick={onNew}
          title="New chat"
          className={`flex items-center gap-2 bg-[#2304CF] hover:bg-[#1c00a6] text-white rounded-lg transition-colors ${
            open ? 'w-full px-3 py-2 text-xs font-semibold justify-center' : 'w-9 h-9 justify-center mx-auto'
          }`}
        >
          <span className="material-symbols-outlined text-[16px]">add</span>
          {open && 'New chat'}
        </button>
      </div>

      {open && (
        <div className="flex-1 overflow-y-auto custom-scrollbar px-2 py-3 mt-1 flex flex-col gap-1">
          {loading && <p className="text-xs text-slate-400 px-2">Loading…</p>}
          {!loading && conversations.length === 0 && (
            <p className="text-xs text-slate-400 px-2 leading-relaxed">No past conversations yet — ask something to start one.</p>
          )}
          {conversations.map((c) => (
            <AiConversationItem
              key={c.id}
              conv={c}
              active={c.id === activeId}
              onSelect={onSelect}
              onRename={onRename}
              onDelete={onDelete}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function AiConversationItem({
  conv,
  active,
  onSelect,
  onRename,
  onDelete,
}: ConversationActions & { conv: Conversation; active: boolean }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(conv.title);

  function startEdit(e: MouseEvent) {
    e.stopPropagation();
    setTitle(conv.title); // seed from the current prop, not a stale mount-time value
    setEditing(true);
  }

  function save() {
    const t = title.trim();
    if (t && t !== conv.title) onRename(conv.id, t);
    setEditing(false);
  }

  return (
    <div
      onClick={() => !editing && onSelect(conv.id)}
      className={`group flex items-center gap-1 rounded-lg px-2 py-2 cursor-pointer transition-colors ${
        active ? 'bg-[#E0E0FF] text-[#00006E]' : 'hover:bg-[#E0E0FF]/50 text-slate-700'
      }`}
    >
      {editing ? (
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); save(); }
            if (e.key === 'Escape') { setEditing(false); }
          }}
          onClick={(e) => e.stopPropagation()}
          className="flex-1 min-w-0 bg-white border border-[#2304CF] rounded px-1.5 py-0.5 text-xs focus:outline-none"
        />
      ) : (
        <div className="flex-1 min-w-0">
          <p className="truncate text-xs font-semibold">{conv.title}</p>
          <p className="text-[10px] text-slate-400">{fmtUpdated(conv.updated_at)}</p>
        </div>
      )}
      {!editing && (
        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={startEdit}
            title="Rename"
            className="p-1 rounded hover:bg-white/70 text-slate-500 hover:text-[#2304CF]"
          >
            <span className="material-symbols-outlined text-[14px]">edit</span>
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onDelete(conv.id); }}
            title="Delete"
            className="p-1 rounded hover:bg-white/70 text-slate-500 hover:text-[#BA1A1A]"
          >
            <span className="material-symbols-outlined text-[14px]">delete</span>
          </button>
        </div>
      )}
    </div>
  );
}

interface MessageBubbleProps {
  m: Bubble;
  index: number;
  active: ActiveConv;
  menu: ContextMenuState | null;
  openMenu: OpenMenu;
  onSave: (index: number, text: string) => void;
  onDelete: (index: number) => void;
  readOnly: boolean;
}

function MessageBubble({ m, index, active, menu, openMenu, onSave, onDelete, readOnly }: MessageBubbleProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.text);

  const isMine = m.from === 'me';
  const menuKey = `message-${index}`;
  const isSelected = menu?.id === menuKey;
  const bubbleName = m.authorName || active.name;
  const bubbleAvatarConv: AvatarConv = m.authorName ? { avatar: m.authorAvatar } : active;

  const menuItems: ContextMenuItem[] = [
    {
      key: 'edit',
      label: 'Edit',
      icon: 'edit',
      disabled: !isMine,
      disabledReason: !isMine ? 'You can only edit your own messages.' : undefined,
      onClick: () => {
        setText(m.text);
        setEditing(true);
      },
    },
    {
      key: 'delete',
      label: 'Delete',
      icon: 'delete',
      danger: true,
      disabled: !isMine,
      disabledReason: !isMine ? 'You can only delete your own messages.' : undefined,
      onClick: () => onDelete(index),
    },
  ];
  const longPress = useLongPress((e) => { if (!readOnly) openMenu(e, menuKey, menuItems); });

  function save() {
    if (!text.trim()) return;
    onSave(index, text.trim());
    setEditing(false);
  }

  if (isMine) {
    return (
      <div
        onContextMenu={(e) => { if (!readOnly) openMenu(e, menuKey, menuItems); }}
        {...(readOnly ? {} : longPress)}
        className={`flex gap-3 max-w-2xl self-end flex-row-reverse rounded-xl -mx-1.5 px-1.5 py-1 ${isSelected ? 'bg-[#E0E0FF]/40' : ''}`}
      >
        <div className="flex flex-col gap-1 w-full items-end">
          <div className="flex items-baseline gap-2 flex-row-reverse">
            <span className="font-semibold text-slate-900 text-sm">You</span>
            <span className="text-[10px] text-slate-400">{m.time}</span>
          </div>
          {editing ? (
            <div className="w-full flex flex-col items-end gap-1.5">
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={2}
                autoFocus
                className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={save}
                  className="px-3 py-1 rounded-lg text-xs font-semibold text-white bg-[#2304CF] hover:bg-[#1c03a6] transition-colors"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="px-3 py-1 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="bg-[#2304CF] text-white rounded-2xl rounded-tr-sm p-3.5 text-sm">
              {m.text}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      onContextMenu={(e) => { if (!readOnly) openMenu(e, menuKey, menuItems); }}
      {...(readOnly ? {} : longPress)}
      className={`flex gap-3 max-w-2xl rounded-xl -mx-1.5 px-1.5 py-1 ${isSelected ? 'bg-[#E0E0FF]/40' : ''}`}
    >
      <div className="mt-1 shrink-0">
        <Avatar conv={bubbleAvatarConv} size={8} />
      </div>
      <div className="flex flex-col gap-1 w-full">
        <div className="flex items-baseline gap-2">
          <span className="font-semibold text-slate-900 text-sm">{bubbleName}</span>
          <span className="text-[10px] text-slate-400">{m.time}</span>
        </div>
        <div
          className={`rounded-2xl rounded-tl-sm p-3.5 text-sm whitespace-pre-line ${
            m.degraded
              ? 'bg-amber-50 text-amber-800 border border-amber-200'
              : 'bg-slate-50 border border-slate-100 text-slate-900'
          }`}
        >
          {m.text}
        </div>
      </div>
    </div>
  );
}

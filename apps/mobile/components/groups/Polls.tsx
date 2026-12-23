import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Check, Vote } from 'lucide-react-native';
import { alertFailure, confirmAction, SectionHead, SmallButton } from '@/components/Actions';
import { Field, FormSheet } from '@/components/Forms';
import { ListState } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, StatusBadge } from '@/components/UI';
import { useApiAction, useApiGet } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { showMoment, typedMoment } from '@/lib/pure/dates';
import { countLabel } from '@/lib/pure/lists';
import { colors, font, fontSize, radius, spacing } from '@/lib/theme';

interface Poll {
  id: string; question: string; isMultiple?: boolean; closesAt?: string | null; isClosed?: boolean; canClose?: boolean;
  voteCount?: number; voterCount?: number; myVotes?: number[];
  breakdown?: { index: number; label: string; count?: number }[];
}

/** Polls with their tally and the viewer's own choice. The server never says who voted for what. */
export function GroupPolls({ groupId, canCreate }: { groupId: string; canCreate: boolean }) {
  const polls = useApiGet<Poll[]>(`/groups/${groupId}/polls`);
  const [creating, setCreating] = useState(false);
  return (
    <View style={{ gap: spacing.md }}>
      {canCreate ? <SectionHead title="Polls"><SmallButton title="New poll" onPress={() => setCreating(true)} /></SectionHead> : null}
      {polls.data?.length ? polls.data.map((poll) => <PollCard key={`${poll.id}:${(poll.myVotes ?? []).join()}`} poll={poll} />) : (
        <ListState query={polls} empty={{ icon: <Vote color={colors.gray300} size={40} />, title: 'No polls yet', subtitle: canCreate ? 'Create one to settle a quick group decision.' : undefined }} />
      )}
      {creating ? <NewPoll groupId={groupId} onClose={() => setCreating(false)} /> : null}
    </View>
  );
}

function PollCard({ poll }: { poll: Poll }) {
  const write = useApiAction('get');
  const mine = poll.myVotes ?? [];
  const [chosen, setChosen] = useState<number[]>(mine);
  const total = poll.voteCount ?? 0;
  const changed = chosen.length !== mine.length || chosen.some((i) => !mine.includes(i));

  const vote = (optionIndices: number[]) => write.mutate({ path: `/groups/polls/${poll.id}/vote`, body: { optionIndices } }, { onError: alertFailure('Your vote was not recorded') });
  const pick = (index: number) => {
    if (poll.isMultiple) setChosen((now) => (now.includes(index) ? now.filter((i) => i !== index) : [...now, index]));
    else if (!mine.includes(index)) vote([index]);
  };
  const close = () => confirmAction('Close this poll?', 'No one can vote after it is closed.', 'Close poll', () =>
    write.mutate({ path: `/groups/polls/${poll.id}/close` }, { onError: alertFailure('Could not close the poll') }));

  return (
    <Card style={{ gap: spacing.sm }}>
      <View style={s.head}>
        <Text style={s.question}>{poll.question}</Text>
        {poll.isClosed ? <StatusBadge label="Closed" /> : null}
      </View>
      <Text style={s.meta}>
        {[countLabel(poll.voterCount, 'voter'), poll.isMultiple ? 'several choices allowed' : null, poll.closesAt && !poll.isClosed ? `closes ${showMoment(poll.closesAt)}` : null].filter(Boolean).join(' · ')}
      </Text>
      {(poll.breakdown ?? []).map((option) => {
        const count = option.count ?? 0;
        const percent = total > 0 ? Math.round((count / total) * 100) : 0;
        const on = poll.isMultiple ? chosen.includes(option.index) : mine.includes(option.index);
        return (
          <Pressable key={option.index} onPress={() => pick(option.index)} disabled={poll.isClosed || write.isPending} style={[s.option, on && { borderColor: colors.brand500 }]}
            accessibilityRole={poll.isMultiple ? 'checkbox' : 'radio'} accessibilityState={{ checked: on, disabled: !!poll.isClosed }} accessibilityLabel={`${option.label}, ${countLabel(count, 'vote')}`}>
            <View style={[s.fill, { width: `${percent}%` }]} />
            {on ? <Check color={colors.brand600} size={14} /> : null}
            <Text style={s.optionText}>{option.label}</Text>
            <Text style={s.meta}>{count} ({percent}%)</Text>
          </Pressable>
        );
      })}
      <View style={s.actions}>
        {!poll.isClosed && poll.canClose ? <SmallButton title="Close poll" tone="quiet" onPress={close} disabled={write.isPending} /> : null}
        {!poll.isClosed && poll.isMultiple ? <SmallButton title={mine.length ? 'Change vote' : 'Vote'} onPress={() => vote(chosen)} disabled={!chosen.length || !changed} busy={write.isPending} /> : null}
      </View>
    </Card>
  );
}

function NewPoll({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const create = useApiAction('get');
  const [question, setQuestion] = useState('');
  const [text, setText] = useState('');
  const [multiple, setMultiple] = useState(false);
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const options = text.split('\n').map((o) => o.trim()).filter(Boolean);
    const closesAt = typedMoment(day, time);
    if (!question.trim() || options.length < 2) return setError('Add a question and at least two options, one per line.');
    if (options.length > 20 || options.some((o) => o.length > 200)) return setError('Use up to 20 options of up to 200 characters each.');
    if (closesAt === null) return setError('Enter the closing day as YYYY-MM-DD and the time as HH:MM, or leave both empty.');
    setError(null);
    create.mutate({ path: `/groups/${groupId}/polls`, body: { question: question.trim(), options, isMultiple: multiple, ...(closesAt ? { closesAt } : {}) } },
      { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) });
  };

  return (
    <FormSheet title="New poll" cta="Create" busy={create.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <Field label="Question" value={question} onChangeText={setQuestion} placeholder="What time should we leave the hotel?" maxLength={500} />
      <Field label="Options, one per line" value={text} onChangeText={setText} placeholder={'6:00\n7:00'} multiline />
      <View style={{ flexDirection: 'row' }}>
        <SmallButton title={multiple ? 'Several choices allowed' : 'Allow several choices'} tone={multiple ? 'primary' : 'quiet'} onPress={() => setMultiple((v) => !v)} />
      </View>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="Closes on (optional)" value={day} onChangeText={setDay} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" /></View>
        <View style={{ flex: 1 }}><Field label="At" value={time} onChangeText={setTime} placeholder="18:00" keyboardType="numbers-and-punctuation" /></View>
      </View>
    </FormSheet>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  question: { flex: 1, fontSize: fontSize.base, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500 },
  option: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, overflow: 'hidden' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: colors.brand50 },
  optionText: { flex: 1, fontSize: fontSize.sm, color: colors.gray800 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm },
});

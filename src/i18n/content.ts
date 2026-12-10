/** 课程内容键 @builtin_content_* 的中文翻译表（56 键） */
const DICT: Record<string, string> = {
  "@builtin_content_progressive_drumming_course": "循序渐进架子鼓课程",
  "@builtin_content_practice_with_a_plan_work_through_hands_feet_grooves_fills":
    "有计划地练习：手部、脚部、律动与加花逐项突破",
  "@builtin_content_stick_control": "基础手法训练（Stick Control）",
  "@builtin_content_basic_lessons": "基础课程",
  "@builtin_content_warm_up": "热身",
  "@builtin_content_daily_warm_up": "每日热身",
  "@builtin_content_hands": "手部",
  "@builtin_content_hands_1": "手部练习 1",
  "@builtin_content_feet": "脚部",
  "@builtin_content_feet_1": "脚部练习 1",
  "@builtin_content_feet_2": "脚部练习 2",
  "@builtin_content_basics": "基础",
  "@builtin_content_grooves": "律动",
  "@builtin_content_grooves_1": "律动练习 1",
  "@builtin_content_grooves_2": "律动练习 2",
  "@builtin_content_grooves_3": "律动练习 3",
  "@builtin_content_fills": "加花",
  "@builtin_content_fills_1": "加花练习 1",
  "@builtin_content_fills_2": "加花练习 2",
  "@builtin_content_fills_3": "加花练习 3",
  "@builtin_content_independence": "四肢协调",
  "@builtin_content_independence_1": "四肢协调 1",
  "@builtin_content_single_strokes": "单击练习",
  "@builtin_content_1_6": "单击练习 1–6",
  "@builtin_content_7_12": "单击练习 7–12",
  "@builtin_content_13_18": "单击练习 13–18",
  "@builtin_content_19_24": "单击练习 19–24",
  "@builtin_content_25_30": "单击练习 25–30",
  "@builtin_content_31_36": "单击练习 31–36",
  "@builtin_content_37_42": "单击练习 37–42",
  "@builtin_content_43_48": "单击练习 43–48",
  "@builtin_content_49_54": "单击练习 49–54",
  "@builtin_content_55_60": "单击练习 55–60",
  "@builtin_content_61_66": "单击练习 61–66",
  "@builtin_content_67_72": "单击练习 67–72",
  "@builtin_content_enable_auto_tempo_and_work_up_from_a_slow_tempo_to_your_li":
    "开启自动提速：从慢速开始，逐步提升到你的极限速度",
  "@builtin_content_make_the_difference_between_strong_and_soft_snare_notes_cl":
    "让军鼓强音与弱音的对比清晰可辨",
  "@builtin_content_accent_the_snare_notes_marked_with_by_playing_them_more_st":
    "将标记出的军鼓音符演奏得更强，突出重音",
  "@builtin_content_practice_starting_with_a_left_hand_accent_too":
    "也要从左手重音开始练习",
  "@builtin_content_double_strokes_make_each_stroke_sound_as_consistent_as_pos":
    "双跳练习：让每一次击打听起来尽可能一致",
  "@builtin_content_do_not_forget_the_left_hand": "不要忘记左手",
  "@builtin_content_right_hand_focus": "右手重点练习",
  "@builtin_content_play_r_on_the_snare_with_your_right_hand_and_l_with_your_l":
    "军鼓上的 R 用右手演奏、L 用左手演奏",
  "@builtin_content_now_use_both_hands_together_make_the_notes_sound_at_exactl":
    "现在双手配合，让音符在完全相同的时刻发声",
  "@builtin_content_classic_fundamentals_go_beyond_hands_try_your_left_hand_wi":
    "经典基本功不止于手部——试着让左手也参与进来",
  "@builtin_content_these_are_quarter_notes_one_note_per_beat":
    "这些是四分音符：每拍一个音",
  "@builtin_content_these_are_eighth_notes_two_notes_per_beat":
    "这些是八分音符：每拍两个音",
  "@builtin_content_pay_attention_to_note_durations": "注意音符时值",
  "@builtin_content_start_with_the_hi_hat_then_add_the_snare_then_the_kick":
    "先练踩镲，再加入军鼓，然后加入底鼓",
  "@builtin_content_play_a_steady_right_hand_rhythm_then_add_left_hand_snare_n":
    "右手保持稳定节奏，然后加入左手军鼓音符",
  "@builtin_content_now_add_kick_notes_with_your_right_foot":
    "现在用右脚加入底鼓音符",
  "@builtin_content_triplet_practice": "三连音练习",
  "@builtin_content_a_little_more_challenge": "多一点挑战",
  "@builtin_content_increase_the_intensity": "提升强度",
  "@builtin_content_combined_skills_test": "综合技能测试",
  "@builtin_content_time_to_test_your_skills": "检验你技能的时刻到了",
};

export function t(value: string | undefined | null): string {
  if (!value) return "";
  if (value.startsWith("@builtin_content_")) {
    return DICT[value] ?? value.replace("@builtin_content_", "").replace(/_/g, " ");
  }
  return value;
}

export const KNOWN_KEYS = Object.keys(DICT).length;

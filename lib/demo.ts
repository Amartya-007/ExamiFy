// Generate an ISO timestamp relative to the current date.
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 864e5).toISOString();

export const demoFeedback: Record<string, Feedback> = {
  // Frontend Developer: detailed technical feedback.
  i1: {
    id: "f1",
    interviewId: "i1",
    totalScore: 78,
    createdAt: iso(1),

    categoryScores: [
      {
        name: "Communication Skills",
        score: 82,
        comment:
          "Clear, structured answers. You signposted your points well, though two answers ran long before reaching the conclusion.",
      },
      {
        name: "Technical Knowledge",
        score: 74,
        comment:
          "Solid on React fundamentals and hooks. The explanation of Server Components mixed up hydration and streaming.",
      },
      {
        name: "Problem Solving",
        score: 80,
        comment:
          "Good debugging approach: you measured first, then narrowed down. Mention trade-offs earlier.",
      },
      {
        name: "Cultural Fit",
        score: 79,
        comment:
          "Showed ownership and curiosity. Connect examples to the team's product more directly.",
      },
      {
        name: "Confidence and Clarity",
        score: 75,
        comment: "Calm delivery. A few filler words at the start of answers; pause instead.",
      },
    ],

    strengths: [
      "Structured answers with a clear beginning and end",
      "Strong grasp of hooks and component composition",
      "Measured, step-by-step debugging story",
    ],

    areasForImprovement: [
      "Separate hydration from streaming when explaining Server Components",
      "Lead with the answer, then the detail",
      "Quantify impact in the bug story (time saved, users affected)",
    ],

    finalAssessment:
      "A confident junior frontend candidate with strong React fundamentals and a clear communication style. Tightening the explanation of server rendering and leading with conclusions would move this into a strong hire.",

    // Sample conversation between the interviewer and candidate.
    transcript: [
      {
        role: "assistant",
        content:
          "Hello! Thanks for joining. Let's start: can you explain what the virtual DOM is and why React uses it?",
      },
      {
        role: "user",
        content:
          "Sure. The virtual DOM is a lightweight copy of the real DOM that React keeps in memory. When state changes, React builds a new tree, diffs it against the previous one and applies only the changes to the real DOM, which keeps updates fast.",
      },
      {
        role: "assistant",
        content:
          "Good. What are React Server Components, and how do they differ from server-side rendering?",
      },
      {
        role: "user",
        content:
          "Server Components run only on the server and send a serialized result, so their code never ships to the browser. SSR renders HTML for the first load, but the components still hydrate on the client.",
      },
      {
        role: "assistant",
        content: "How would you type a custom hook that fetches data in TypeScript?",
      },
    ],
  },

  // React Native Developer: technical feedback.
  i4: {
    id: "f4",
    interviewId: "i4",
    totalScore: 58,
    createdAt: iso(13),

    categoryScores: [
      {
        name: "Communication Skills",
        score: 63,
        comment: "",
      },
      {
        name: "Technical Knowledge",
        score: 55,
        comment: "",
      },
      {
        name: "Problem Solving",
        score: 60,
        comment: "",
      },
      {
        name: "Cultural Fit",
        score: 58,
        comment: "",
      },
      {
        name: "Confidence and Clarity",
        score: 52,
        comment: "",
      },
    ],

    strengths: [],
    areasForImprovement: [],

    finalAssessment:
      "Knows the basics of React Native; navigation and state answers stayed shallow.",
  },

  // Frontend Developer: behavioral feedback.
  i5: {
    id: "f5",
    interviewId: "i5",
    totalScore: 69,
    createdAt: iso(7),

    categoryScores: [
      {
        name: "Communication Skills",
        score: 76,
        comment: "",
      },
      {
        name: "Technical Knowledge",
        score: 62,
        comment: "",
      },
      {
        name: "Problem Solving",
        score: 68,
        comment: "",
      },
      {
        name: "Cultural Fit",
        score: 74,
        comment: "",
      },
      {
        name: "Confidence and Clarity",
        score: 65,
        comment: "",
      },
    ],

    strengths: [],
    areasForImprovement: [],

    finalAssessment: "Clear teamwork stories; conflict example lacked an outcome.",
  },

  // Full Stack Engineer: mixed interview feedback.
  i2: {
    id: "f2",
    interviewId: "i2",
    totalScore: 64,
    createdAt: iso(4),

    categoryScores: [
      {
        name: "Communication Skills",
        score: 70,
        comment: "",
      },
      {
        name: "Technical Knowledge",
        score: 62,
        comment: "",
      },
      {
        name: "Problem Solving",
        score: 66,
        comment: "",
      },
      {
        name: "Cultural Fit",
        score: 63,
        comment: "",
      },
      {
        name: "Confidence and Clarity",
        score: 60,
        comment: "",
      },
    ],

    strengths: [],
    areasForImprovement: [],

    finalAssessment:
      "Good system design instincts; the database indexing answer needed more depth.",
  },
};

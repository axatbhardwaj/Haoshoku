const {
	Action,
	ActionPanel,
	Clipboard,
	Form,
	Toast,
	closeMainWindow,
	showToast,
} = require("@vicinae/api");
const { createElement, useEffect, useRef, useState } = require("react");
const { createArdiaClient } = require("./ardia.js");

const ardia = createArdiaClient();

function AskGemini() {
	const [question, setQuestion] = useState("");
	const request = useRef(null);
	useEffect(() => () => request.current?.abort(), []);

	async function resetAndClose() {
		setQuestion("");
		await closeMainWindow({
			clearRootSearch: true,
			popToRootType: "immediate",
		});
	}

	async function submit() {
		if (request.current) return;
		if (!question.trim()) {
			await showToast({
				style: Toast.Style.Failure,
				title: "Enter a question.",
			});
			return;
		}

		const controller = new AbortController();
		request.current = controller;
		try {
			await ardia.openGemini(controller.signal);
			controller.signal.throwIfAborted();
			await Clipboard.copy(question, { concealed: true });
			if (!controller.signal.aborted) await resetAndClose();
		} catch {
			if (!controller.signal.aborted) {
				await showToast({
					style: Toast.Style.Failure,
					title: "Could not open Gemini or copy the question.",
				});
			}
		} finally {
			request.current = null;
		}
	}

	return createElement(
		Form,
		{
			navigationTitle: "Ask Gemini",
			enableDrafts: false,
			actions: createElement(
				ActionPanel,
				null,
				createElement(Action.SubmitForm, {
					title: "Copy Question & Open Gemini",
					onSubmit: submit,
				}),
				createElement(Action, {
					title: "Cancel",
					onAction: async () => {
						request.current?.abort();
						await resetAndClose();
					},
				}),
			),
		},
		createElement(Form.TextArea, {
			id: "question",
			title: "Question",
			autoFocus: true,
			storeValue: false,
			value: question,
			onChange: setQuestion,
		}),
		createElement(Form.Description, {
			text: "In Gemini, click the chat field, press Ctrl+V, then press Enter.",
		}),
	);
}

exports.default = AskGemini;

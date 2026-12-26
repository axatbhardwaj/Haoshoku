const {
	Action,
	ActionPanel,
	List,
	Toast,
	closeMainWindow,
	showToast,
} = require("@vicinae/api");
const { createElement, useEffect, useRef, useState } = require("react");
const { createArdiaClient } = require("./ardia.js");

const ardia = createArdiaClient();

function Search({ profile, kind }) {
	const bookmarks = kind === "bookmarks";
	const [query, setQuery] = useState("");
	const [result, setResult] = useState(null);
	const activating = useRef(false);

	useEffect(() => {
		const request = new AbortController();
		const search = bookmarks
			? ardia.searchBookmarks(profile, query, request.signal)
			: ardia.listTabs(profile, request.signal);
		search.then(
			(items) => {
				if (!request.signal.aborted) setResult({ query, items });
			},
			(error) => {
				if (!request.signal.aborted) setResult({ query, error: error.message });
			},
		);
		return () => request.abort();
	}, [bookmarks, profile, query]);

	async function activate(item) {
		if (activating.current) return;
		activating.current = true;
		try {
			if (bookmarks) await ardia.openBookmark(profile, item);
			else await ardia.focusTab(profile, item);
			await closeMainWindow({
				clearRootSearch: true,
				popToRootType: "immediate",
			});
		} catch (error) {
			await showToast({ style: Toast.Style.Failure, title: error.message });
		} finally {
			activating.current = false;
		}
	}

	const current = result?.query === query ? result : null;
	return createElement(
		List,
		{
			isLoading: !current,
			searchBarPlaceholder: `Search ${profile} ${kind} in Ardia`,
			filtering: !bookmarks,
			throttle: bookmarks,
			onSearchTextChange: bookmarks ? setQuery : undefined,
		},
		current &&
			createElement(List.EmptyView, {
				title: current.error
					? "Ardia unavailable"
					: `No ${profile} ${kind} found`,
				description: current.error,
			}),
		current?.items?.map((item) =>
			createElement(List.Item, {
				key: item.id,
				title: item.title,
				subtitle: item.host,
				keywords: [item.host],
				actions: createElement(
					ActionPanel,
					null,
					createElement(Action, {
						title: bookmarks ? "Open in Ardia" : "Focus Tab in Ardia",
						onAction: () => activate(item),
					}),
				),
			}),
		),
	);
}

exports.makeSearch = (profile, kind) =>
	function ArdiaCommand() {
		return createElement(Search, { profile, kind });
	};

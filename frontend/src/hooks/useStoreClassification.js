import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getClassificationCatalog, getRestaurantClassification, updateStoreClassification } from "../api/storeApi.js";

export const classificationLimits = { categories: 20, tags: 30, nameLength: 50 };
const fields = ["categories", "tags"];
const emptyNames = { categories: [], tags: [] };
const emptyInputs = { categories: "", tags: "" };

function issue(code, field) {
    return Object.assign(new Error(code), { code, field });
}

function namesFrom(response) {
    const names = {};
    for (const field of fields) {
        if (!Array.isArray(response?.[field]) || !response[field].every(item => typeof item?.name === "string" && item.name.length > 0)) {
            throw issue("INVALID_RESPONSE");
        }
        names[field] = [...new Set(response[field].map(item => item.name))];
    }
    return names;
}

function sameNames(left, right) {
    return left.length === right.length && left.every(name => right.includes(name));
}

export default function useStoreClassification(restaurantId, enabled) {
    const [previousRestaurantId, setPreviousRestaurantId] = useState(restaurantId);
    const [revision, setRevision] = useState(0);
    const [resource, setResource] = useState(null);
    const [catalog, setCatalog] = useState(null);
    const [baseline, setBaseline] = useState(emptyNames);
    const [draft, setDraft] = useState(emptyNames);
    const [inputs, setInputs] = useState(emptyInputs);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [saved, setSaved] = useState(false);
    const [mustReload, setMustReload] = useState(false);
    const generation = useRef(0);
    const lock = useRef(false);

    if (!Object.is(previousRestaurantId, restaurantId)) {
        setPreviousRestaurantId(restaurantId);
        setResource(null);
        setCatalog(null);
        setBaseline(emptyNames);
        setDraft(emptyNames);
        setInputs(emptyInputs);
        setBusy(false);
        setError(null);
        setSaved(false);
        setMustReload(false);
    }

    useLayoutEffect(() => {
        // 점포가 바뀌거나 화면을 벗어나면 이전 요청의 응답을 무효화한다.
        return () => { generation.current += 1; };
    }, [restaurantId]);

    const current = resource?.restaurantId === restaurantId && resource?.revision === revision;
    const catalogCurrent = catalog?.restaurantId === restaurantId && catalog?.revision === revision;
    const loading = enabled && restaurantId != null && !current;
    const catalogLoading = enabled && restaurantId != null && !catalogCurrent;

    useEffect(() => {
        if (!loading) return;
        const epoch = generation.current;
        const controller = new AbortController();
        getRestaurantClassification(restaurantId, { signal: controller.signal }).then(data => {
            if (controller.signal.aborted || epoch !== generation.current) return;
            const names = namesFrom(data);
            setBaseline(names);
            setDraft(names);
            setInputs(emptyInputs);
            setResource({ restaurantId, revision, error: null });
            setMustReload(false);
        }).catch(failure => {
            if (!controller.signal.aborted && epoch === generation.current) {
                setResource({ restaurantId, revision, error: failure });
            }
        });
        return () => controller.abort();
    }, [loading, restaurantId, revision]);

    useEffect(() => {
        if (!catalogLoading) return;
        const epoch = generation.current;
        const controller = new AbortController();
        getClassificationCatalog({ signal: controller.signal }).then(data => {
            if (controller.signal.aborted || epoch !== generation.current) return;
            setCatalog({ restaurantId, revision, names: namesFrom(data), unavailable: false });
        }).catch(() => {
            if (!controller.signal.aborted && epoch === generation.current) {
                setCatalog({ restaurantId, revision, names: emptyNames, unavailable: true });
            }
        });
        return () => controller.abort();
    }, [catalogLoading, restaurantId, revision]);

    const loadError = current ? resource.error : null;
    const ready = enabled && restaurantId != null && current && !loadError;
    const hasInput = fields.some(field => inputs[field].trim());
    const changed = fields.some(field => !sameNames(draft[field], baseline[field]));
    const dirty = changed || hasInput;
    const editable = ready && !busy && !mustReload;
    const canSave = editable && changed && !hasInput;

    function setInput(field, value) {
        if (!editable || lock.current || !fields.includes(field)) return;
        setInputs(previous => ({ ...previous, [field]: value }));
        setError(null);
        setSaved(false);
    }

    function add(field) {
        if (!editable || lock.current || !fields.includes(field)) return;
        const name = inputs[field].trim();
        if (!name || name.length > classificationLimits.nameLength) {
            setError(issue("CLASSIFICATION_NAME", field));
            return;
        }
        if (draft[field].includes(name)) {
            setError(issue("CLASSIFICATION_DUPLICATE", field));
            return;
        }
        if (draft[field].length >= classificationLimits[field]) {
            setError(issue("CLASSIFICATION_LIMIT", field));
            return;
        }
        setDraft(previous => ({ ...previous, [field]: [...previous[field], name] }));
        setInputs(previous => ({ ...previous, [field]: "" }));
        setError(null);
        setSaved(false);
    }

    function remove(field, name) {
        if (!editable || lock.current || !fields.includes(field)) return;
        setDraft(previous => ({ ...previous, [field]: previous[field].filter(item => item !== name) }));
        setError(null);
        setSaved(false);
    }

    function reset() {
        if (!editable || lock.current) return;
        setDraft(baseline);
        setInputs(emptyInputs);
        setError(null);
        setSaved(false);
    }

    function reload() {
        if (lock.current) return;
        setError(null);
        setSaved(false);
        setRevision(value => value + 1);
    }

    async function save() {
        if (!canSave || lock.current) return;
        const overLimit = fields.find(field => draft[field].length > classificationLimits[field]);
        if (overLimit) {
            setError(issue("CLASSIFICATION_LIMIT", overLimit));
            return;
        }
        const invalidName = fields.find(field => draft[field].some(name => !name.trim() || name.length > classificationLimits.nameLength));
        if (invalidName) {
            setError(issue("CLASSIFICATION_NAME", invalidName));
            return;
        }

        const epoch = generation.current;
        lock.current = true;
        setBusy(true);
        setError(null);
        setSaved(false);
        try {
            await updateStoreClassification(restaurantId, draft);
            if (epoch !== generation.current) return;
            setBaseline(draft);
            setSaved(true);
            setRevision(value => value + 1);
        } catch (failure) {
            if (epoch !== generation.current) return;
            setError(failure);
            if (!failure.status || failure.status >= 500 || failure.code === "INVALID_RESPONSE") setMustReload(true);
        } finally {
            lock.current = false;
            if (epoch === generation.current) setBusy(false);
        }
    }

    return {
        draft, inputs, suggestions: catalogCurrent ? catalog.names : emptyNames,
        catalogUnavailable: catalogCurrent && catalog.unavailable,
        loadError, loading, ready, dirty, hasInput, editable, canSave, busy, error, saved, mustReload,
        setInput, add, remove, reset, reload, save
    };
}

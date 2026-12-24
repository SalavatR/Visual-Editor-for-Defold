;; Runs the form for .appmanifest files of the installed Defold editor, without its window.
;; Which libraries belong to a choice differs from version to version, and only the editor knows.
(ns defold-studio.app-manifest
  (:require [clojure.string :as string]
            [dynamo.graph :as g]
            [editor.app-manifest]
            [editor.resource :as resource]))

(g/initialize! {})
;; Stand-ins for what a node asks of the rest of the editor: a workspace and a language server.
(g/defnode Workspace
  (property resource-types g/Any)
  (property resource-types-non-editable g/Any)
  (property resource-kind-extensions g/Any)
  (property editable-proj-path? g/Any)
  (property unloaded-proj-path? g/Any)
  (property localization g/Any)
  (property root g/Any))
(def workspace (g/make-node! Workspace))
(let [set-value (resolve 'dynamo.graph/set-graph-value!)
      silent (fn [_] nil)]
  (if (some #(= 2 (count %)) (:arglists (meta set-value)))
    (set-value :lsp silent)
    (set-value 0 :lsp silent)))

(deftype File [])
;; `extend` takes methods that a version does not know.
(extend File resource/Resource
  {:children (constantly nil) :ext (constantly "appmanifest") :type-ext (constantly "appmanifest")
   :resource-type (constantly nil) :lookup-resource-type (constantly nil) :source-type (constantly :file)
   :exists? (constantly true) :read-only? (constantly false) :openable? (constantly true) :editable? (constantly true) :loaded? (constantly true)
   :path (constantly "file.appmanifest") :abs-path (constantly nil) :proj-path (constantly "/file.appmanifest") :resource-name (constantly "file.appmanifest")
   :workspace (constantly workspace) :resource-hash (constantly 1)})

(def labels
  (delay
    (into {}
          (keep #(let [[_ k v] (re-matches #"property\.appmanifest\.(\S+)\s*=\s*(.*)" %)] (when k [k v])))
          (some-> (or (clojure.java.io/resource "localization/en.editor_localization") nil) slurp string/split-lines))))

(defn- label [id message]
  (or (@labels id) (:fallback message) id))
(defn- one-line [s] (string/replace (str s) #"[\t\r\n]+" " "))

;; One line for each field: id, label, help, kind, value, then value and label of every option.
(defn- field [id {:keys [value label edit-type visible] :or {visible true}}]
  (let [n (subs (str id) 1)
        options (when (= :choicebox (:type edit-type)) (:options edit-type))
        value (when-not (g/error? value) value)
        text #(if (keyword? %) (subs (str %) 1) (str %))]
    (when (and visible (or options (= g/Bool (:type edit-type)) (instance? Boolean value)))
      (string/join "\t" (map one-line (concat [n (defold-studio.app-manifest/label n label) (get @labels (str n ".tooltip") "") (if options "choice" "bool") (text value)]
                                              (mapcat (fn [[v l]] [(text v) l]) options)))))))

(defn- option [property value]
  (if (= :choicebox (:type (:edit-type property)))
    (or (some (fn [[v _]] (when (= value (if (keyword? v) (subs (str v) 1) (str v))) v)) (:options (:edit-type property)))
        (throw (ex-info (str "Unknown choice " value) {})))
    (= value "true")))

(defn- problem [node output]
  (let [v (g/node-value node output)]
    (when (g/error? v)
      (or (some :message (tree-seq :causes :causes v)) "This is not a valid app manifest"))))

;; Fields, an empty line, and the text of the file after `id` was set to `value` (nothing is set for an empty id).
(defn run [text id value]
  (let [node (g/make-node! editor.app-manifest/AppManifestNode :resource (File.))]
    (try
      (g/set-property! node :modified-lines (string/split text #"\r?\n" -1))
      (when-let [message (problem node :manifest)] (throw (ex-info message {})))
      (when-not (string/blank? id)
        (let [k (keyword id)
              property (get-in (g/node-value node :_properties) [:properties k])]
          (when-not property (throw (ex-info (str "This version of Defold has no setting " id) {})))
          (g/set-property! node k (option property value))))
      (let [{:keys [properties display-order]} (g/node-value node :_properties)
            fields (keep #(some->> (properties %) (field %)) (filter keyword? (flatten display-order)))]
        (str (string/join "\n" fields) "\n\n" (string/join "\n" (g/node-value node :lines))))
      (finally
        (g/delete-node! node)))))

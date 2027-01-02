import { createContext, useContext } from 'react';
import english from './en';

export const HomeText = createContext(english);
export const useHomeText = () => useContext(HomeText);
